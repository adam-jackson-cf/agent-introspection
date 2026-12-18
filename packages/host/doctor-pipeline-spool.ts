/**
 * ClickHouse-backed fleet spool health diagnostics for doctor.
 * Ported from `src/agent_introspection/host/doctor_pipeline.py`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { DATABASE } from "../facts/registry";
import { isPlainRecord } from "./doctor-harness-types";

export const SPOOL_GAP_FLOOR = 2;
export const SPOOL_GAP_FRACTION = 0.02;
export const HOOK_OUTAGE_LAG_SECONDS = 24 * 3600;
export const HOOK_FRESHNESS_WINDOW_DAYS = 7;
export const ATTRIBUTION_WINDOW_DAYS = 7;
export const ATTRIBUTION_MIN_TASKS_7D = 10;
export const ATTRIBUTION_MIN_TASKS_24H = 5;
export const ATTRIBUTION_WARN_RATIO = 0.8;

const RELAY_CLI_PREFIX = "relay-";

const PIPELINE_RAW_SPOOL_SQL =
  "SELECT host, reported_at, age_seconds, state, " +
  "pending, rejected, oldest_pending_seconds, " +
  "last_error_class, cli_version, " +
  "hooks_sent, hooks_received, hooks_loaded " +
  `FROM ${DATABASE}.pipeline_raw_spool ` +
  "ORDER BY host FORMAT JSONEachRow";

export interface SpoolHostEntry {
  readonly host: string;
  readonly state: string;
  readonly pending: number | null;
  readonly rejected: number | null;
  readonly last_error_class: string;
  readonly cli_version: string;
  readonly legacy_cli_version: boolean;
  readonly delivery_gap: boolean;
  readonly delivery_gap_stage: string;
  readonly issues: string[];
}

export interface FleetSpoolSummary {
  readonly hosts: SpoolHostEntry[];
  readonly exceptions: SpoolHostEntry[];
}

export function parseJsonRows(raw: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed: unknown = JSON.parse(trimmed);
    if (isPlainRecord(parsed)) rows.push(parsed);
  }
  return rows;
}

export function toOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === "boolean") {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  const text = String(value).trim();
  if (!text || !/^[+-]?\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

export function isPipelineQueryError(error: unknown): boolean {
  return (
    error instanceof FactsError ||
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    error instanceof TypeError
  );
}

function hasCountGap(expected: number | null, actual: number | null): boolean {
  if (expected === null || actual === null) return false;
  const allowance = Math.max(
    SPOOL_GAP_FLOOR,
    Math.ceil(expected * SPOOL_GAP_FRACTION),
  );
  return expected - actual > allowance;
}

function deliveryGapStage(
  sent: number | null,
  received: number | null,
  loaded: number | null,
): string {
  const signozGap = hasCountGap(sent, received);
  const factsGap = hasCountGap(received, loaded);
  if (signozGap && factsGap) return "signoz_and_facts";
  if (signozGap) return "signoz";
  if (factsGap) return "facts_store";
  return "";
}

/** Return true when a reporting host's cli_version predates relay-batch/1 (`relay-*`). */
export function isLegacyCliVersion(cliVersion: string): boolean {
  const version = cliVersion.trim();
  return Boolean(version) && !version.startsWith(RELAY_CLI_PREFIX);
}

interface SpoolIssueInput {
  readonly state: string;
  readonly deliveryGapStage: string;
  readonly rejected: number | null;
  readonly lastErrorClass: string;
  readonly cliVersion: string;
}

function spoolHostIssues(input: SpoolIssueInput): string[] {
  const issues: string[] = [];
  if (input.state === "unknown") issues.push("heartbeat stale (unknown)");
  if (input.deliveryGapStage) {
    issues.push(`delivery_gap (${input.deliveryGapStage})`);
  }
  if (input.rejected !== null && input.rejected > 0) {
    issues.push(`${input.rejected} rejected`);
  }
  if (input.lastErrorClass) issues.push(`last error ${input.lastErrorClass}`);
  if (isLegacyCliVersion(input.cliVersion)) {
    issues.push(`legacy cli_version ${input.cliVersion}`);
  }
  return issues;
}

function evaluateSpoolHost(
  row: Readonly<Record<string, unknown>>,
): SpoolHostEntry {
  const host = String(row["host"] ?? "").trim() || "(unknown)";
  const state = String(row["state"] ?? "").trim();
  const rejected = toOptionalInt(row["rejected"]);
  const lastError = String(row["last_error_class"] ?? "").trim();
  const cliVersion = String(row["cli_version"] ?? "").trim();
  const stage = deliveryGapStage(
    toOptionalInt(row["hooks_sent"]),
    toOptionalInt(row["hooks_received"]),
    toOptionalInt(row["hooks_loaded"]),
  );
  const issues = spoolHostIssues({
    state,
    deliveryGapStage: stage,
    rejected,
    lastErrorClass: lastError,
    cliVersion,
  });
  return {
    host,
    state,
    pending: toOptionalInt(row["pending"]),
    rejected,
    last_error_class: lastError,
    cli_version: cliVersion,
    legacy_cli_version: isLegacyCliVersion(cliVersion),
    delivery_gap: Boolean(stage),
    delivery_gap_stage: stage,
    issues,
  };
}

/** Query `introspection.pipeline_raw_spool` across reporting hosts, skipping on error. */
export async function fleetSpoolSummary(
  run: SqlRunner,
): Promise<FleetSpoolSummary | null> {
  let rows: Record<string, unknown>[];
  try {
    rows = parseJsonRows(await run(PIPELINE_RAW_SPOOL_SQL));
  } catch (error) {
    if (isPipelineQueryError(error)) return null;
    throw error;
  }
  const hosts = rows.map(evaluateSpoolHost);
  const exceptions = hosts.filter((entry) => entry.issues.length > 0);
  return { hosts, exceptions };
}

function hasOperationalIssue(entry: SpoolHostEntry): boolean {
  return (
    entry.state === "unknown" ||
    entry.delivery_gap ||
    (entry.rejected ?? 0) > 0 ||
    Boolean(entry.last_error_class)
  );
}

/** Build detail suffix, fix strings, and extra fields from `fleetSpoolSummary`. */
export function fleetSpoolFindings(
  fleet: FleetSpoolSummary,
  cmd: (subcommand: string) => string,
): readonly [string, string[], Record<string, unknown>] {
  const { hosts, exceptions } = fleet;
  if (hosts.length === 0) return ["", [], {}];
  const extra: Record<string, unknown> = { fleet_hosts: hosts };
  if (exceptions.length === 0) {
    return [`; ${hosts.length} fleet host(s) reporting`, [], extra];
  }
  extra["fleet_exceptions"] = exceptions;
  const parts = exceptions.map(
    (item) => `${item.host} (${item.issues.join(", ")})`,
  );
  const detailSuffix = `; fleet spool exceptions: ${parts.join("; ")}`;
  const fixes: string[] = [];
  if (exceptions.some((item) => item.legacy_cli_version)) {
    fixes.push(
      `upgrade legacy host runtime(s) with \`${cmd("relay install")}\` ` +
        "(gateway requires schema agent-introspection.relay-batch/1)",
    );
  }
  if (exceptions.some(hasOperationalIssue)) {
    fixes.push(
      `inspect affected host(s) with \`${cmd("relay doctor")}\` and \`${cmd("relay flush")}\``,
    );
  }
  return [detailSuffix, fixes, extra];
}
