import { type Row } from "../../src/contracts";
import { HARNESS_LABEL } from "../../src/harnesses.generated";
import { type Params, type RouteCounts, type Unrouted } from "./coverage";

const UNRESOLVED_HARNESS_KEY = "unresolved";
const UNRESOLVED_HARNESS_LABEL = "unresolved (Codex hook)";

const NON_ERROR_LOADER_STATUS: Record<
  string,
  { status_label: string; error_category: string; error_summary: string }
> = {
  Running: {
    status_label: "Running",
    error_category: "running",
    error_summary: "—",
  },
  WaitingForDependencies: {
    status_label: "Waiting for dependencies",
    error_category: "waiting",
    error_summary: "—",
  },
};

export function classifyLoaderStatus(row: Row): {
  status_label: string;
  error_category: string;
  error_summary: string;
} {
  if (Number(row["refresh_error"] ?? 0) === 1) {
    const code = Number(row["error_code"] ?? 0);
    return code === 241
      ? {
          status_label: "Memory limit exceeded",
          error_category: "memory_limit_exceeded",
          error_summary: "Memory limit exceeded",
        }
      : {
          status_label: "Refresh failed",
          error_category: code > 0 ? "clickhouse_error" : "refresh_failed",
          error_summary: "Refresh failed",
        };
  }
  const activeStatus = NON_ERROR_LOADER_STATUS[String(row["status"] ?? "")];
  if (activeStatus) return activeStatus;
  if (Number(row["stale"] ?? 0) === 1) {
    return {
      status_label: "Overdue",
      error_category: "overdue",
      error_summary: "Overdue",
    };
  }
  return { status_label: "OK", error_category: "ok", error_summary: "—" };
}

export const decorateLoaders = (rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, ...classifyLoaderStatus(row) }));

export const FACT_LAG_WARN_SECONDS = 3600;
export const FACT_LAG_CRITICAL_SECONDS = 21_600;
export const HOST_PARITY_GOOD_PCT = 95;
export const HOST_PARITY_WARN_PCT = 50;

export type ThresholdStatus =
  "healthy" | "warning" | "critical" | "missing" | "empty";

export function classifyFactLag(row: Row): ThresholdStatus {
  if (Number(row["facts_missing"] ?? 0) === 1) return "missing";
  const lag = Number(row["lag_seconds"] ?? 0);
  if (lag > FACT_LAG_CRITICAL_SECONDS) return "critical";
  if (lag > FACT_LAG_WARN_SECONDS) return "warning";
  return "healthy";
}

export function classifyHostParity(row: Row): ThresholdStatus {
  if (Number(row["calls"] ?? 0) <= 0) return "empty";
  const rate = Number(row["fill_rate"] ?? 0);
  if (rate >= HOST_PARITY_GOOD_PCT) return "healthy";
  if (rate >= HOST_PARITY_WARN_PCT) return "warning";
  return "critical";
}

export const decorateFreshness = (rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, lag_status: classifyFactLag(row) }));

export const decorateHostParity = (rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, parity_status: classifyHostParity(row) }));

const REQUIRED_CHECK_QUERIES: ReadonlyArray<[string, readonly string[]]> = [
  ["loader", ["loaders", "loader_summary"]],
  ["hook spool", ["spool_status"]],
  ["freshness lag", ["freshness", "freshness_summary"]],
  ["source parity", ["parity", "parity_summary"]],
  ["usage-to-task parity", ["usage_to_task_parity"]],
  ["host parity", ["host_parity"]],
  ["hook-OTel parity", ["hook_otel_parity"]],
  ["output length parity", ["output_length_parity"]],
  ["daily rows", ["daily_rows"]],
  ["sanitization by harness", ["sanitization_by_harness"]],
  [
    "Jev decisions",
    ["jev_decisions", "jev_judgments", "jev_failures", "jev_rubric_versions"],
  ],
  ["sidecar judges", ["sidecar_judges"]],
  ["probe runs", ["probe_runs"]],
];

function extraSettledUnavailable(
  settledErrors: Record<string, string>,
  covered: Set<string>,
): string[] {
  const errorKeys = Object.keys(settledErrors);
  const recombRe = /^(?:recomb:)|:(all|harness)$/;
  const extra = errorKeys.some((key) => recombRe.test(key))
    ? ["recombination"]
    : [];
  for (const key of errorKeys) {
    if (!covered.has(key) && !recombRe.test(key)) extra.push(key);
  }
  return extra;
}

export function unavailableChecks(
  settledErrors: Record<string, string>,
  routes: RouteCounts | null,
  sanitization: Row[] | null,
  unrouted: Unrouted | null,
): string[] {
  const unavailable: string[] = [];
  if (routes === null) unavailable.push("coverage");
  if (sanitization === null) unavailable.push("sanitization");
  if (unrouted === null) unavailable.push("unrouted");
  const covered = new Set<string>();
  for (const [label, keys] of REQUIRED_CHECK_QUERIES) {
    for (const key of keys) covered.add(key);
    if (keys.some((key) => key in settledErrors)) unavailable.push(label);
  }
  return [...unavailable, ...extraSettledUnavailable(settledErrors, covered)];
}

export const decorateDailyRows = (rows: Row[]): Row[] =>
  rows.map((row) => {
    const raw = String(row["harness"] ?? "");
    const harnessKey = raw === "" ? UNRESOLVED_HARNESS_KEY : raw;
    const harnessLabel =
      raw === ""
        ? UNRESOLVED_HARNESS_LABEL
        : ((HARNESS_LABEL as Record<string, string>)[raw] ?? raw);
    return { ...row, harness_key: harnessKey, harness_label: harnessLabel };
  });

export const loaderExceptions = (rows: Row[]): Row[] =>
  rows.filter((row) => Number(row["stale"]) === 1);

export const freshnessExceptions = (rows: Row[]): Row[] =>
  rows.filter((row) => Number(row["facts_missing"]) === 1);

export const selectedHarness = (params: Params) => {
  const harness = params["harness"] ?? "";
  return (rows: Row[]): Row[] =>
    harness === "" ? rows : rows.filter((row) => row["harness"] === harness);
};
