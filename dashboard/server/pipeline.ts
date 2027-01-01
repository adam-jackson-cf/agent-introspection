import type { Registry, Row } from "../src/contracts";
import { batchSettled, live, shortMessage, type Query } from "./clickhouse";
import type { PipelineRollupKey } from "./refreshers";
import { PIPELINE_RAW_SPOOL } from "./record-route";
import { assemblePipelineData } from "./pipeline/assemble";
import {
  isWholeUtcDayWindow,
  type Params,
  type RouteCounts,
  type Unrouted,
} from "./pipeline/coverage";
import {
  DAILY_ROWS,
  DAILY_ROWS_ROLLUP,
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
  LOADERS,
  PARITY,
  recombinationQueries,
  SANITIZATION_BY_HARNESS,
} from "./pipeline/sanitization";

export { PIPELINE_RAW_SPOOL } from "./record-route";
export {
  contributions,
  countsFromRollupRows,
  countsFromRows,
  coverageGrid,
  isWholeUtcDayWindow,
  ROUTE_COUNTS_PRIOR_ROLLUP_QUERY,
  ROUTE_COUNTS_ROLLUP_QUERY,
  routeCountQueries,
  routeCounts,
  UNROUTED_ROLLUP_QUERY,
  unroutedFromRollupRows,
  unroutedQuery,
  unroutedRows,
  unroutedTotalsQuery,
  type CoverageState,
  type RouteCounts,
  type Unrouted,
} from "./pipeline/coverage";
export {
  DAILY_ROWS_ROLLUP,
  hookEligibleHarnesses,
  hookOtelParityQuery,
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  UNREGISTERED_SERVICES,
} from "./pipeline/jev-and-parity";
export {
  assembleSanitizationBundle,
  FRESHNESS,
  LOADERS,
  PARITY,
  recombinationQueries,
  recombine,
  SANITIZATION_BY_HARNESS,
  SANITIZATION_ROLLUP_QUERY,
  sanitizationBundle,
  sanitizationRows,
  summarizeFreshness,
  summarizeLoaders,
  summarizeParity,
  type SanitizationBundle,
} from "./pipeline/sanitization";
export {
  buildPipelineVerdict,
  classifyFactLag,
  classifyHostParity,
  classifyLoaderStatus,
  FACT_LAG_CRITICAL_SECONDS,
  FACT_LAG_WARN_SECONDS,
  HOST_PARITY_GOOD_PCT,
  HOST_PARITY_WARN_PCT,
  type ThresholdStatus,
} from "./pipeline/verdict";

export type PipelineRawChecks = {
  spool_status?: Promise<Row[]>;
  freshness?: Promise<Row[]>;
  parity?: Promise<Row[]>;
  unregistered_services?: Promise<Row[]>;
};

export type PipelineShared = {
  counts: Promise<RouteCounts>;
  sanitization: Promise<Row[]>;
  sanitizationByHarness?: Promise<Row[]>;
  unrouted: Promise<Unrouted>;
  rawChecks?: PipelineRawChecks;
  readyRollups?: ReadonlySet<PipelineRollupKey>;
};

const UNKNOWN_TABLE_RE =
  /UNKNOWN_TABLE|Unknown table|Code:\s*60|doesn't exist/i;
const RECOMB_KEY_RE = /^(?:recomb:)|:(all|harness)$/;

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

const OPTIONAL_PIPELINE_SQL: ReadonlyArray<[string, string]> = [
  ["freshness", FRESHNESS],
  ["parity", PARITY],
  ["sanitization_by_harness", SANITIZATION_BY_HARNESS],
  ["spool_status", PIPELINE_RAW_SPOOL],
  ["unregistered_services", UNREGISTERED_SERVICES],
];

function sharedCheckMap(shared: PipelineShared): Map<string, Promise<Row[]>> {
  const map = new Map<string, Promise<Row[]>>();
  if (shared.sanitizationByHarness)
    map.set("sanitization_by_harness", shared.sanitizationByHarness);
  for (const [key, promise] of Object.entries(shared.rawChecks ?? {})) {
    if (promise) map.set(key, promise);
  }
  return map;
}

function buildPipelineQueries(
  registry: Registry,
  params: Params,
  shared: PipelineShared,
  provided: ReadonlyMap<string, Promise<Row[]>>,
): Record<string, string> {
  const useIngestRollup =
    shared.readyRollups?.has("daily_ingest_counts") &&
    isWholeUtcDayWindow(params);
  const queries: Record<string, string> = {
    loaders: LOADERS,
    usage_to_task_parity: USAGE_TO_TASK_PARITY,
    daily_rows: useIngestRollup ? DAILY_ROWS_ROLLUP : DAILY_ROWS,
    jev_decisions: JEV_DECISIONS,
    jev_judgments: JEV_JUDGMENTS,
    jev_failures: JEV_FAILURES,
    jev_rubric_versions: JEV_RUBRIC_VERSIONS,
    sidecar_judges: SIDECAR_JUDGES,
    probe_runs: PROBE_RUNS,
    host_parity: HOST_PARITY,
    hook_otel_parity: hookOtelParityQuery(registry),
    output_length_parity: OUTPUT_LENGTH_PARITY,
    ...recombinationQueries(),
  };
  for (const [key, sql] of OPTIONAL_PIPELINE_SQL) {
    if (!provided.has(key)) queries[key] = sql;
  }
  return queries;
}

async function settleExtraChecks(
  provided: ReadonlyMap<string, Promise<Row[]>>,
): Promise<{
  data: Record<string, Row[]>;
  errors: Record<string, string>;
}> {
  const data: Record<string, Row[]> = {};
  const errors: Record<string, string> = {};
  await Promise.all(
    [...provided.entries()].map(async ([key, promise]) => {
      data[key] = (await settle(promise, key, errors)) ?? [];
    }),
  );
  return { data, errors };
}

export async function pipelineData(
  query: Query,
  registry: Registry,
  params: Params,
  withinSnapshots: boolean,
  shared: PipelineShared,
): Promise<{ data: Record<string, Row[]>; errors: Record<string, string> }> {
  const provided = sharedCheckMap(shared);
  const queries = buildPipelineQueries(registry, params, shared, provided);
  const failed: Record<string, string> = {};
  const [settled, extra, routes, sanitization, unrouted] = await Promise.all([
    batchSettled(query, withinSnapshots ? queries : live(queries), params),
    settleExtraChecks(provided),
    settle(shared.counts, "coverage", failed),
    settle(shared.sanitization, "sanitization", failed),
    settle(shared.unrouted, "unrouted", failed),
  ]);
  const mergedData: Record<string, Row[]> = { ...settled.data, ...extra.data };
  const rawErrors: Record<string, string> = {
    ...settled.errors,
    ...extra.errors,
  };
  const mergedSettledErrors: Record<string, string> = {};
  const errors: Record<string, string> = { ...failed };
  for (const [key, message] of Object.entries(rawErrors)) {
    if (key === "unregistered_services" && UNKNOWN_TABLE_RE.test(message))
      continue;
    mergedSettledErrors[key] = message;
    errors[RECOMB_KEY_RE.test(key) ? "recombination" : key] = message;
  }
  const parts = Object.keys(queries).length + provided.size + 3;
  if (Object.keys(rawErrors).length + Object.keys(failed).length === parts)
    throw new Error(Object.values(errors)[0]);
  return {
    data: assemblePipelineData({
      registry,
      params,
      results: mergedData,
      settledErrors: mergedSettledErrors,
      routes,
      sanitization,
      unrouted,
    }),
    errors,
  };
}
