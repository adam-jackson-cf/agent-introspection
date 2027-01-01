import type { Registry, Row } from "../../src/contracts";
import { spoolExceptions, spoolSummary, withDelivery } from "../record-route";
import {
  coverageByView,
  coverageGrid,
  coverageStates,
  coverageSummary,
  unroutedSummary,
  type Params,
  type RouteCounts,
  type Unrouted,
} from "./coverage";
import {
  recombine,
  summarizeFreshness,
  summarizeLoaders,
  summarizeParity,
} from "./sanitization";
import {
  buildPipelineVerdict,
  decorateDailyRows,
  decorateFreshness,
  decorateHostParity,
  decorateLoaders,
  freshnessExceptions,
  loaderExceptions,
  selectedHarness,
  unavailableChecks,
} from "./verdict";

const PIPELINE_RESULT_KEYS = [
  "spool_status",
  "loaders",
  "freshness",
  "parity",
  "host_parity",
  "unregistered_services",
  "hook_otel_parity",
  "usage_to_task_parity",
  "sanitization_by_harness",
  "daily_rows",
  "jev_decisions",
  "jev_judgments",
  "jev_failures",
  "jev_rubric_versions",
  "sidecar_judges",
  "probe_runs",
  "output_length_parity",
] as const;

type PipelineResultKey = (typeof PIPELINE_RESULT_KEYS)[number];
type NormalizedResults = Record<PipelineResultKey, Row[]>;

function normalizeResults(results: Record<string, Row[]>): NormalizedResults {
  const normalized = {} as NormalizedResults;
  for (const key of PIPELINE_RESULT_KEYS) {
    normalized[key] = results[key] ?? [];
  }
  return normalized;
}

export function assemblePipelineData(args: {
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
  const r = normalizeResults(results);
  const selected = selectedHarness(params);
  const coverage = selected(routes ? coverageGrid(registry, routes) : []);
  const spool = withDelivery(r.spool_status, [], []);
  const loaders = decorateLoaders(r.loaders);
  const loaderSummary = summarizeLoaders(loaders);
  const freshness = decorateFreshness(r.freshness);
  const freshnessSummary = summarizeFreshness(freshness);
  const parity = r.parity;
  const paritySummary = summarizeParity(parity);
  const hostParity = decorateHostParity(r.host_parity);
  const sanitizationRowsOut = sanitization ?? [];
  const coverageSummaryRow = coverageSummary(coverage);
  const spoolExceptionRows = spoolExceptions(spool);
  const unregisteredServices = r.unregistered_services;
  const activeDisabledHarnesses = new Set(
    coverage
      .filter((row) => row["state"] === "not in use, rows present")
      .map((row) => String(row["harness"])),
  ).size;
  const verdict = buildPipelineVerdict({
    unexplained: Number(coverageSummaryRow["unexplained"] ?? 0),
    parity,
    sanitization: sanitizationRowsOut,
    loadersFailing: Number(loaderSummary[0]?.["failing"] ?? 0),
    spoolExceptions: spoolExceptionRows.length,
    freshness,
    hostParity,
    hookOtelParity: r.hook_otel_parity,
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
    loader_summary: loaderSummary,
    freshness,
    freshness_summary: freshnessSummary,
    parity,
    parity_summary: paritySummary,
    usage_to_task_parity: r.usage_to_task_parity,
    recombination: recombine(results, settledErrors),
    sanitization: sanitizationRowsOut,
    sanitization_by_harness: r.sanitization_by_harness,
    daily_rows: decorateDailyRows(r.daily_rows),
    jev_decisions: r.jev_decisions,
    jev_judgments: r.jev_judgments,
    jev_failures: r.jev_failures,
    jev_rubric_versions: r.jev_rubric_versions,
    sidecar_judges: r.sidecar_judges,
    probe_runs: r.probe_runs,
    host_parity: hostParity,
    hook_otel_parity: r.hook_otel_parity,
    output_length_parity: r.output_length_parity,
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
