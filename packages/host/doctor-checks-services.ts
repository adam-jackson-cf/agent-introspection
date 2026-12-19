/**
 * Schedule, prompt-labels, dashboard ClickHouse reachability, and dashboard
 * service readiness checks for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { isLocalHost } from "../core/config";
import {
  backupStatus,
  defaultBackupDir,
  type BackupStatusResult,
} from "../facts/backup";
import { checkHttpReadiness, logFile } from "./dashboard-service";
import { isQueryParseError } from "./doctor-checks-facts";
import { check, isPlainRecord, type Check } from "./doctor-harness";
import {
  addressOf,
  CLICKHOUSE_HTTP_FIX,
  DASHBOARD_URL_ENV,
  doctorCmd,
  errorName,
  noRunReason,
  responseText,
  type DoctorState,
} from "./doctor-types";

function legacyFix(state: DoctorState): string {
  return (
    "update the CLI (`bun packages/cli/build.ts` or reinstall `@adam-jackson-cf/agent-introspection`), then " +
    `\`${doctorCmd(state.options, "facts schedule install")}\` retires the legacy job`
  );
}

function scheduleJobName(status: Readonly<Record<string, unknown>>): string {
  const scheduler = String(status["scheduler"] ?? "");
  const name = String(status["label"] ?? status["unit"] ?? "");
  return `${scheduler} job ${name}`;
}

function scheduleCheck(
  state: DoctorState,
  status: Readonly<Record<string, unknown>>,
): Check {
  const job = scheduleJobName(status);
  if (status["installed"] && status["loaded"]) {
    return check("schedule", "pass", `${job} is installed and loaded`);
  }
  if (state.run === null) {
    return check(
      "schedule",
      "info",
      `${job} is not running; this machine reaches no SigNoz ClickHouse, so it is ` +
        'not the host (a machine without SigNoz sets [machine] role = "additional" ' +
        "and ships telemetry through `relay.mjs`)",
    );
  }
  const legacy = isPlainRecord(status["legacy"]) ? status["legacy"] : null;
  if (legacy && legacy["loaded"]) {
    return check(
      "schedule",
      "warn",
      `${job} is not running; the legacy job ${String(legacy["label"])} still runs the sync`,
      legacyFix(state),
    );
  }
  const scheduleFix = doctorCmd(state.options, "facts schedule install");
  if (status["installed"]) {
    return check(
      "schedule",
      "fail",
      `${job} is installed but not loaded`,
      scheduleFix,
    );
  }
  return check(
    "schedule",
    "fail",
    `${job} is not installed on this SigNoz host`,
    scheduleFix,
  );
}

function lingerCheck(linger: boolean): Check {
  if (linger) {
    return check(
      "schedule_linger",
      "pass",
      "lingering is on: the timer runs logged out",
    );
  }
  return check(
    "schedule_linger",
    "warn",
    "lingering is off: the timer stops when you log out",
    'loginctl enable-linger "$USER"',
  );
}

export async function scheduleChecks(state: DoctorState): Promise<Check[]> {
  const status = await state.probes.scheduleStatus();
  const primary = scheduleCheck(state, status);
  const checks: Check[] = [primary];
  const legacy = isPlainRecord(status["legacy"]) ? status["legacy"] : null;
  if (legacy && primary.status !== "warn") {
    checks.push(
      check(
        "schedule_legacy",
        "warn",
        `the legacy job ${String(legacy["label"])} is still installed or loaded`,
        legacyFix(state),
      ),
    );
  }
  if (status["scheduler"] === "systemd") {
    checks.push(lingerCheck(Boolean(status["linger"])));
  }
  return checks;
}

export function labelsCheck(state: DoctorState): Check {
  if (state.config.labelsTypesafeKeyCommand !== null) {
    return check(
      "prompt_labels",
      "pass",
      "[labels] typesafe_key_command is set (not run here)",
    );
  }
  return check(
    "prompt_labels",
    "off",
    "no TypeSafe API key: prompt labels are optional and off",
    "to label prompts, set [labels] typesafe_key_command (a command that prints " +
      "the key, such as a Keychain lookup)",
  );
}

async function resolveDashboardUrl(
  state: DoctorState,
): Promise<readonly [string, string]> {
  const envUrl = state.probes.harness.environ[DASHBOARD_URL_ENV];
  if (envUrl && !(await state.probes.dashboardStatus())["installed"]) {
    return [envUrl, DASHBOARD_URL_ENV];
  }
  return [state.config.signoz.clickhouseUrl, "[signoz] clickhouse_url"];
}

export async function dashboardCheck(state: DoctorState): Promise<Check> {
  const [url, source] = await resolveDashboardUrl(state);
  const [hostname] = addressOf(url);
  if (!isLocalHost(hostname)) {
    return check(
      "dashboard",
      "warn",
      `the URL in ${source} is not on this machine, so the dashboard refuses it`,
      CLICKHOUSE_HTTP_FIX,
    );
  }
  let status: number;
  let body: Uint8Array | Buffer | string;
  try {
    [status, body] = await state.probes.httpGet(
      `${url.replace(/\/+$/, "")}/ping`,
    );
  } catch (error) {
    return check(
      "dashboard",
      "warn",
      `ClickHouse at ${source} does not answer /ping (${errorName(error)})`,
      CLICKHOUSE_HTTP_FIX,
    );
  }
  if (status === 200 && responseText(body).trim() === "Ok.") {
    return check("dashboard", "pass", `ClickHouse at ${source} answers /ping`);
  }
  return check(
    "dashboard",
    "warn",
    `ClickHouse at ${source} answered /ping with HTTP ${status}`,
    CLICKHOUSE_HTTP_FIX,
  );
}

export async function dashboardServiceCheck(
  state: DoctorState,
): Promise<Check> {
  const install =
    `\`${doctorCmd(state.options, "dashboard install --repo <checkout>")}\` builds it and ` +
    "(re)starts the service";
  const status = await state.probes.dashboardStatus();
  if (!status["installed"]) {
    return check(
      "dashboard_service",
      "off",
      "the dashboard is not installed as a service",
      `optional: ${install}`,
    );
  }
  if (!status["loaded"]) {
    return check(
      "dashboard_service",
      "warn",
      "the dashboard service is installed but not running",
      install,
    );
  }
  const port = state.config.dashboard.port;
  const readiness = await checkHttpReadiness(port, state.probes.httpGet);
  if (!readiness.ready) {
    return check(
      "dashboard_service",
      "warn",
      readiness.detail,
      `read ${logFile(state.probes.harness.home)}, then ${install}`,
      {
        readiness_state: readiness.state,
        status_code: readiness.status_code,
      },
    );
  }
  return check("dashboard_service", "pass", readiness.detail);
}

function backupWarnDetail(status: BackupStatusResult): string {
  const tables = status.tables_past_retention.join(", ");
  const latest = status.latest_backup_at;
  const incompleteKeys = Object.keys(status.incomplete_tables);
  const prefix =
    `${tables} hold history older than ${status.retention_days} days ` +
    `(oldest ${String(status.oldest_ts)})`;
  if (latest === null) return `${prefix} and no backup exists`;
  if (incompleteKeys.length > 0) {
    const staleTables = [...incompleteKeys].sort().join(", ");
    return (
      `${prefix}; latest backup ${latest} is incomplete for ${staleTables} ` +
      "(live rows exceed backed-up rows)"
    );
  }
  if (status.latest_backup_is_recent) {
    return (
      `${prefix}; latest backup ${latest} does not cover the ` +
      `${status.retention_days}-day retention window`
    );
  }
  return `${prefix}; latest backup ${latest} is older than ${status.max_age_days} days`;
}

export async function factsBackupCheck(state: DoctorState): Promise<Check> {
  if (state.run === null) {
    return check(
      "facts_backup",
      "info",
      `not checked: ${noRunReason(state.config)}`,
    );
  }
  const backupDir = state.options.backupDir ?? defaultBackupDir();
  let status: BackupStatusResult;
  try {
    status = await backupStatus(state.run, backupDir);
  } catch (error) {
    if (isQueryParseError(error)) {
      return check(
        "facts_backup",
        "info",
        `not checked: ${errorName(error)}`,
        `run \`${doctorCmd(state.options, "facts install")}\` if the facts store is not set up yet`,
      );
    }
    throw error;
  }
  if (!status.needs_backup) {
    const oldest = status.oldest_ts;
    const detail =
      oldest === null
        ? `no facts history older than ${status.retention_days} days`
        : `facts history starts at ${oldest} (within ${status.retention_days} days)`;
    return check("facts_backup", "pass", detail);
  }
  if (status.has_recent_backup) {
    return check(
      "facts_backup",
      "pass",
      `facts history starts at ${String(status.oldest_ts)}; ` +
        `latest backup at ${String(status.latest_backup_at)}`,
      "",
      { latest_manifest: status.latest_manifest },
    );
  }
  const extra: Record<string, unknown> = {
    tables_past_retention: status.tables_past_retention,
    oldest_ts: status.oldest_ts,
    latest_backup_at: status.latest_backup_at,
  };
  if (Object.keys(status.incomplete_tables).length > 0) {
    extra["incomplete_tables"] = status.incomplete_tables;
  }
  return check(
    "facts_backup",
    "warn",
    backupWarnDetail(status),
    `run \`${doctorCmd(state.options, "facts backup")}\` before any SigNoz upgrade or stack recreation`,
    extra,
  );
}
