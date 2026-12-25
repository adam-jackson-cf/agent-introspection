import type { Registry, Row } from "../src/contracts";
import { batchSettled, live, shortMessage, type Query } from "./clickhouse";
import {
  PIPELINE_RAW_SPOOL,
  spoolExceptions,
  spoolSummary,
  withDelivery,
} from "./record-route";
import {
  contributions,
  coverageByView,
  coverageGrid,
  coverageStates,
  coverageSummary,
  countsFromRows,
  routeCountQueries,
  routeCounts,
  unroutedQuery,
  unroutedRows,
  unroutedSummary,
  unroutedTotalsQuery,
  type CoverageState,
  type Params,
  type RouteCounts,
  type Unrouted,
} from "./pipeline/coverage";
import {
  DAILY_ROWS,
  hookEligibleHarnesses,
  hookOtelParityQuery,
  HOST_PARITY,
  JEV_DECISIONS,
  JEV_FAILURES,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  OUTPUT_LENGTH_PARITY,
  PROBE_RUNS,
  SIDECAR_JUDGES,
  UNREGISTERED_SERVICES,
  USAGE_TO_TASK_PARITY,
} from "./pipeline/jev-and-parity";
import {
  FRESHNESS,
  FRESHNESS_SUMMARY,
  LOADER_SUMMARY,
  LOADERS,
  PARITY,
  PARITY_SUMMARY,
  recombinationQueries,
  recombine,
  SANITIZATION_BY_HARNESS,
  sanitizationRows,
} from "./pipeline/sanitization";
import {
  buildPipelineVerdict,
  classifyFactLag,
  classifyHostParity,
  classifyLoaderStatus,
  decorateDailyRows,
  decorateFreshness,
  decorateHostParity,
  decorateLoaders,
  FACT_LAG_CRITICAL_SECONDS,
  FACT_LAG_WARN_SECONDS,
  freshnessExceptions,
  HOST_PARITY_GOOD_PCT,
  HOST_PARITY_WARN_PCT,
  loaderExceptions,
  selectedHarness,
  unavailableChecks,
  type ThresholdStatus,
} from "./pipeline/verdict";

export {
  buildPipelineVerdict,
  classifyFactLag,
  classifyHostParity,
  classifyLoaderStatus,
  contributions,
  countsFromRows,
  coverageGrid,
  FACT_LAG_CRITICAL_SECONDS,
  FACT_LAG_WARN_SECONDS,
  hookEligibleHarnesses,
  hookOtelParityQuery,
  HOST_PARITY_GOOD_PCT,
  HOST_PARITY_WARN_PCT,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  LOADERS,
  PARITY,
  recombinationQueries,
  recombine,
  routeCountQueries,
  routeCounts,
  SANITIZATION_BY_HARNESS,
  sanitizationRows,
  unroutedQuery,
  unroutedRows,
  unroutedTotalsQuery,
  type CoverageState,
  type RouteCounts,
  type ThresholdStatus,
  type Unrouted,
};

export type PipelineShared = {
  counts: Promise<RouteCounts>;
  sanitization: Promise<Row[]>;
  unrouted: Promise<Unrouted>;
};

async function settle<T>(
  load: Promise<T>,
  key: string,
  errors: Record<string, string>,
): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    errors[key] = shortMessage(error);
    return null;
  }
}

const rowsOrEmpty = (results: Record<string, Row[]>, key: string): Row[] =>
  results[key] ?? [];

function assemblePipelineData(args: {
  registry: Registry;
  params: Params;
  results: Record<string, Row[]>;
  settledErrors: Record<string, string>;
  routes: RouteCounts | null;
  sanitization: Row[] | null;
  unrouted: Unrouted | null;
}): Record<string, Row[]> {
  const {
    registry,
    params,
    results,
    settledErrors,
    routes,
    sanitization,
    unrouted,
  } = args;
  const selected = selectedHarness(params);
  const coverage = selected(routes ? coverageGrid(registry, routes) : []);
  const spool = withDelivery(rowsOrEmpty(results, "spool_status"), [], []);
  const loaders = decorateLoaders(results["loaders"]!);
  const freshness = decorateFreshness(results["freshness"]!);
  const hostParity = decorateHostParity(results["host_parity"]!);
  const sanitizationRowsOut = sanitization ?? [];
  const coverageSummaryRow = coverageSummary(coverage);
  const spoolExceptionRows = spoolExceptions(spool);
  const unregisteredServices = rowsOrEmpty(results, "unregistered_services");
  const activeDisabledHarnesses = new Set(
    coverage
      .filter((row) => row["state"] === "not in use, rows present")
      .map((row) => String(row["harness"])),
  ).size;
  const verdict = buildPipelineVerdict({
    unexplained: Number(coverageSummaryRow["unexplained"] ?? 0),
    parity: results["parity"]!,
    sanitization: sanitizationRowsOut,
    loadersFailing: Number(results["loader_summary"]?.[0]?.["failing"] ?? 0),
    spoolExceptions: spoolExceptionRows.length,
    freshness,
    hostParity,
    hookOtelParity: results["hook_otel_parity"]!,
    activeDisabledHarnesses,
    unregisteredServices: unregisteredServices.length,
    unavailable: unavailableChecks(
      settledErrors,
      routes,
      sanitization,
      unrouted,
    ),
  });
  const missed = unrouted ?? { list: [], totals: [] };
  return {
    verdict: [verdict],
    loaders,
    loader_summary: results["loader_summary"]!,
    freshness,
    freshness_summary: results["freshness_summary"]!,
    parity: results["parity"]!,
    parity_summary: results["parity_summary"]!,
    usage_to_task_parity: rowsOrEmpty(results, "usage_to_task_parity"),
    recombination: recombine(results, settledErrors),
    sanitization: sanitizationRowsOut,
    sanitization_by_harness: rowsOrEmpty(results, "sanitization_by_harness"),
    daily_rows: decorateDailyRows(results["daily_rows"]!),
    jev_decisions: results["jev_decisions"]!,
    jev_judgments: results["jev_judgments"]!,
    jev_failures: results["jev_failures"]!,
    jev_rubric_versions: rowsOrEmpty(results, "jev_rubric_versions"),
    sidecar_judges: results["sidecar_judges"]!,
    probe_runs: results["probe_runs"]!,
    host_parity: hostParity,
    hook_otel_parity: results["hook_otel_parity"]!,
    output_length_parity: results["output_length_parity"]!,
    coverage,
    coverage_summary: [coverageSummaryRow],
    coverage_states: coverageStates(coverage),
    coverage_by_view: coverageByView(registry, coverage),
    loader_exceptions: loaderExceptions(loaders),
    freshness_exceptions: freshnessExceptions(freshness),
    unrouted: selected(missed.list),
    unrouted_summary: [unroutedSummary(selected(missed.totals))],
    spool_status: spool,
    spool_exceptions: spoolExceptionRows,
    spool_summary: [spoolSummary(spool)],
    unregistered_services: unregisteredServices,
    strays: selected(registry.strays.map((entry) => ({ ...entry }))),
    exclusions: registry.exclusions.map((entry) => ({ ...entry })),
    hidden: registry.hidden.map((entry) => ({ ...entry })),
  };
}

export async function pipelineData(
  query: Query,
  registry: Registry,
  params: Params,
  withinSnapshots: boolean,
  shared: PipelineShared,
): Promise<{ data: Record<string, Row[]>; errors: Record<string, string> }> {
  const queries: Record<string, string> = {
    loaders: LOADERS,
    loader_summary: LOADER_SUMMARY,
    freshness: FRESHNESS,
    freshness_summary: FRESHNESS_SUMMARY,
    parity: PARITY,
    parity_summary: PARITY_SUMMARY,
    usage_to_task_parity: USAGE_TO_TASK_PARITY,
    sanitization_by_harness: SANITIZATION_BY_HARNESS,
    daily_rows: DAILY_ROWS,
    jev_decisions: JEV_DECISIONS,
    jev_judgments: JEV_JUDGMENTS,
    jev_failures: JEV_FAILURES,
    jev_rubric_versions: JEV_RUBRIC_VERSIONS,
    sidecar_judges: SIDECAR_JUDGES,
    probe_runs: PROBE_RUNS,
    host_parity: HOST_PARITY,
    hook_otel_parity: hookOtelParityQuery(registry),
    output_length_parity: OUTPUT_LENGTH_PARITY,
    spool_status: PIPELINE_RAW_SPOOL,
    unregistered_services: UNREGISTERED_SERVICES,
    ...recombinationQueries(),
  };
  const failed: Record<string, string> = {};
  const [settled, routes, sanitization, unrouted] = await Promise.all([
    batchSettled(query, withinSnapshots ? queries : live(queries), params),
    settle(shared.counts, "coverage", failed),
    settle(shared.sanitization, "sanitization", failed),
    settle(shared.unrouted, "unrouted", failed),
  ]);
  const errors: Record<string, string> = { ...failed };
  for (const [key, message] of Object.entries(settled.errors)) {
    if (
      key === "unregistered_services" &&
      /UNKNOWN_TABLE|Unknown table|Code:\s*60|doesn't exist/i.test(message)
    )
      continue;
    errors[/:(all|harness)$/.test(key) ? "recombination" : key] = message;
  }
  const parts = Object.keys(queries).length + 3;
  if (Object.keys(settled.errors).length + Object.keys(failed).length === parts)
    throw new Error(Object.values(errors)[0]);
  return {
    data: assemblePipelineData({
      registry,
      params,
      results: settled.data,
      settledErrors: settled.errors,
      routes,
      sanitization,
      unrouted,
    }),
    errors,
  };
}
