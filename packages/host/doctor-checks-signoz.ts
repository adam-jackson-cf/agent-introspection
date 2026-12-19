/**
 * Config, SigNoz/ClickHouse preflight, and ClickHouse RBAC isolation checks
 * for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { statSync } from "node:fs";
import { join } from "node:path";
import { FactsError, type SqlRunner } from "../core/clickhouse";
import {
  ConfigurationError,
  defaultConfigPath,
  loadConfig,
  type AppConfig,
} from "../core/config";
import { DATABASE } from "../facts/registry";
import {
  check,
  resolveStrictFalse,
  shownPath,
  type Check,
} from "./doctor-harness";
import {
  CLICKHOUSE_HTTP_FIX,
  doctorCmd,
  errorName,
  noRunReason,
  type DoctorState,
} from "./doctor-types";
import {
  LOG_TABLE,
  report as preflightReport,
  SPAN_TABLE,
  type PreflightCheck,
} from "./preflight";

function expandHome(inputPath: string, home: string): string {
  if (inputPath === "~") return home;
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(home, inputPath.slice(2));
  }
  return inputPath;
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isAccessDeniedError(text: string): boolean {
  return (
    text.includes("ACCESS_DENIED") ||
    text.includes("Code: 497") ||
    text.includes("Not enough privileges")
  );
}

function isMissingTableError(text: string): boolean {
  return (
    text.includes("UNKNOWN_TABLE") ||
    text.includes("UNKNOWN_DATABASE") ||
    text.includes("Code: 60") ||
    text.includes("Code: 81")
  );
}

export function configCheck(state: DoctorState): Check {
  const path = state.options.configPath;
  const home = state.probes.harness.home;
  const expanded = path != null ? expandHome(path, home) : null;
  const shown =
    expanded !== null ? resolveStrictFalse(expanded) : defaultConfigPath();
  const display = shownPath(shown, home);
  try {
    state.config = loadConfig(expanded ?? undefined);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return check(
        "config",
        "fail",
        `${error.message}; the checks below use the defaults`,
        `fix the key the error names, or rerun \`${doctorCmd(state.options, "setup")}\``,
        { path: display },
      );
    }
    throw error;
  }
  if (!isRegularFile(shown)) {
    return check(
      "config",
      "info",
      `no file at ${display}: the defaults are in use`,
      `run \`${doctorCmd(state.options, "setup")}\` to choose harnesses and endpoints`,
      { path: display },
    );
  }
  return check("config", "pass", `loaded ${display}`, "", { path: display });
}

function isAdminOnlyPreflightFailure(
  failing: readonly PreflightCheck[],
): boolean {
  if (failing.length === 0) return false;
  const adminOnly = new Set([
    SPAN_TABLE.join("."),
    LOG_TABLE.join("."),
    "facts_database_grants",
  ]);
  const grantsItem = failing.find(
    (item) => item.name === "facts_database_grants",
  );
  const missingGrants = Array.isArray(grantsItem?.["missing"])
    ? grantsItem["missing"]
    : [];
  return (
    failing.every((item) => adminOnly.has(item.name)) &&
    !missingGrants.includes("SELECT")
  );
}

async function isIsolatedReaderMode(
  run: SqlRunner | null,
  failing: readonly PreflightCheck[],
): Promise<boolean> {
  if (run === null || !isAdminOnlyPreflightFailure(failing)) return false;
  let rawDenied = false;
  try {
    await run(
      "SELECT count() FROM (SELECT 1 FROM signoz_logs.distributed_logs_v2 LIMIT 1) " +
        "FORMAT TabSeparated",
    );
  } catch (error) {
    if (!(error instanceof FactsError)) throw error;
    rawDenied = isAccessDeniedError(error.message);
  }
  if (!rawDenied) return false;
  try {
    await run(
      `SELECT count() FROM system.tables WHERE database = '${DATABASE}' ` +
        "FORMAT TabSeparated",
    );
  } catch (error) {
    if (error instanceof FactsError) return false;
    throw error;
  }
  return true;
}

async function unreachableFix(state: DoctorState): Promise<string> {
  let present: boolean;
  try {
    present = Boolean((await state.probes.detect())["signoz_present"]);
  } catch (error) {
    return (
      `\`signoz detect\` raised ${errorName(error)}: check that SigNoz is running ` +
      "and that [signoz] in the config names it"
    );
  }
  if (present) {
    return (
      "SigNoz is present but its ClickHouse HTTP interface does not answer: " +
      CLICKHOUSE_HTTP_FIX
    );
  }
  return (
    "SigNoz seems absent: only if the user asks for a new one, run the onboarding " +
    "skill's guided script, scripts/signoz/install-signoz.sh, with --dry-run first " +
    "(it refuses when SigNoz exists). An additional machine, which sends to " +
    'the host\'s collector, has no SigNoz by design: set [machine] role = "additional" ' +
    "and export_endpoint"
  );
}

export async function signozCheck(state: DoctorState): Promise<Check> {
  const runners: SqlRunner[] = [];
  const connect = async (config: AppConfig): Promise<SqlRunner> => {
    const r = await state.probes.connect(config);
    runners.push(r);
    return r;
  };
  const result = await preflightReport(() => state.config, connect);
  const versionCheck = result.checks.find((item) =>
    Object.hasOwn(item, "version"),
  );
  const version = versionCheck?.["version"];
  if (version !== undefined && runners.length > 0) {
    state.run = runners[runners.length - 1]!;
  }
  const failing = result.checks.filter((item) => item.status === "fail");
  const names = failing.map((item) => item.name);
  if (failing.length === 0) {
    return check(
      "signoz",
      "pass",
      `ClickHouse ${String(version)}; every preflight check passes`,
    );
  }
  if (state.run === null) {
    return check(
      "signoz",
      "fail",
      `ClickHouse is unreachable: ${failing[0]!.detail}`,
      await unreachableFix(state),
      { failing: names },
    );
  }
  if (await isIsolatedReaderMode(state.run, failing)) {
    return check(
      "signoz",
      "pass",
      `ClickHouse ${String(version)} (read-only reader mode); facts reads and ` +
        "view_refreshes pass (admin write-grant and raw SigNoz table checks " +
        "require an admin user)",
      "",
      { mode: "reader", skipped_admin_checks: names },
    );
  }
  const details = failing
    .map((item) => `${item.name}: ${item.detail}`)
    .join("; ");
  return check(
    "signoz",
    "fail",
    `failing preflight checks: ${details}`,
    "fix each failing check at its owner (ClickHouse version, grants, or SigNoz " +
      "columns); never weaken a check",
    { failing: names },
  );
}

export async function clickhouseRbacCheck(state: DoctorState): Promise<Check> {
  if (state.run === null) {
    return check(
      "clickhouse_rbac",
      "info",
      `not checked: ${noRunReason(state.config)}`,
    );
  }
  let raw: string;
  try {
    raw = (
      await state.run(
        "SELECT count() FROM (SELECT 1 FROM signoz_logs.distributed_logs_v2 LIMIT 1) " +
          "FORMAT TabSeparated",
      )
    ).trim();
  } catch (error) {
    if (!(error instanceof FactsError)) throw error;
    if (isAccessDeniedError(error.message)) {
      return check(
        "clickhouse_rbac",
        "pass",
        "ClickHouse user is isolated from raw signoz_logs (ACCESS_DENIED)",
      );
    }
    if (isMissingTableError(error.message)) {
      return check(
        "clickhouse_rbac",
        "off",
        "raw signoz_logs table is absent in this ClickHouse instance",
      );
    }
    return check(
      "clickhouse_rbac",
      "off",
      `RBAC isolation check inconclusive (${errorName(error)})`,
    );
  }
  if (/^\d+$/.test(raw)) {
    return check(
      "clickhouse_rbac",
      "warn",
      "configured ClickHouse user can SELECT from raw signoz_logs.distributed_logs_v2",
      "provision a read-only introspection_reader role " +
        "(readerRoleStatements() in packages/facts/schema-snapshots.ts) for diagnose and dashboard reads",
    );
  }
  return check(
    "clickhouse_rbac",
    "off",
    "ClickHouse RBAC isolation not probed in this environment",
  );
}
