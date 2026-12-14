import {
  VIEW_IDS,
  type Registry,
  type Row,
  type SafetyHygiene,
  type WindowMode,
} from "../../src/contracts";
import { live, type Query } from "../../server/clickhouse";
import { REFRESHERS } from "../../server/refreshers";
import {
  FACET_QUERIES,
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  viewQueriesFor,
} from "../../server/views";
import {
  buildFacetData,
  buildFixtureRegistry,
  buildOverviewData,
  buildRefresherRows,
  buildSessionData,
} from "./fixtures-core";
import { matchPipelineQuery } from "./fixtures-pipeline";
import {
  augmentStressDatasets,
  augmentStressSessionRows,
  shouldInjectFault,
} from "./fixtures-stress";
import {
  buildCostAndSafetyData,
  buildInstructionData,
  buildModelsContextFrictionData,
  buildToolsData,
  buildVerificationData,
} from "./fixtures-themes";

type Handler = (params: Record<string, string>) => Row[];

const REGISTRY_MARKERS = [
  "FROM introspection.signals ",
  "FROM introspection.signal_support",
  "FROM introspection.signal_routes",
  "FROM introspection.signal_strays",
  "FROM introspection.signal_exclusions",
  "FROM introspection.harnesses ORDER BY",
] as const;

function matchRegistry(registry: Registry, sql: string): Row[] | null {
  const tables = [
    registry.signals,
    registry.support,
    registry.routes,
    registry.strays,
    registry.exclusions,
    registry.harnesses,
  ];
  const idx = REGISTRY_MARKERS.findIndex((marker) => sql.includes(marker));
  return idx < 0 ? null : (tables[idx] as unknown as Row[]);
}

function matchesField(
  row: Row,
  field: string,
  wanted: string | undefined,
): boolean {
  if (!wanted || !(field in row)) return true;
  return row[field] === wanted;
}

function matchesRow(row: Row, params: Record<string, string>): boolean {
  const bucketClass =
    params["bucket_class"] === "all" ? "" : params["bucket_class"];
  return (
    matchesField(row, "harness", params["harness"]) &&
    matchesField(row, "project_bucket", params["project_bucket"]) &&
    matchesField(row, "bucket_class", bucketClass)
  );
}

function applyCommonFilters(
  rows: Row[],
  params: Record<string, string>,
): Row[] {
  const windowMode = params["window_mode"] ?? "";
  return rows
    .filter((row) => matchesRow(row, params))
    .map((row) =>
      windowMode && "window_mode" in row
        ? { ...row, window_mode: windowMode }
        : row,
    );
}

function registerSql(
  table: Map<string, Handler>,
  sql: string,
  handler: Handler,
): void {
  table.set(sql, handler);
  const liveSql = live({ q: sql })["q"];
  if (liveSql) table.set(liveSql, handler);
}

function buildViewDatasets(): Record<string, Record<string, Row[]>> {
  const { models, context, friction } = buildModelsContextFrictionData();
  const { cost, safety } = buildCostAndSafetyData();
  return augmentStressDatasets({
    overview: buildOverviewData(),
    verification: buildVerificationData(),
    instruction: buildInstructionData(),
    tools: buildToolsData(),
    models,
    context,
    friction,
    cost,
    safety,
  });
}

function registerViewVariant(
  table: Map<string, Handler>,
  viewData: Record<string, Row[]>,
  queries: Record<string, string>,
  mode: WindowMode,
): void {
  for (const [name, sql] of Object.entries(queries)) {
    const rows = viewData[name] ?? [];
    registerSql(table, sql, (params) =>
      applyCommonFilters(rows, { ...params, window_mode: mode }),
    );
  }
}

function registerViewQueries(
  table: Map<string, Handler>,
  datasets: Record<string, Record<string, Row[]>>,
): void {
  const modes: WindowMode[] = ["calendar", "active"];
  const retainedFlags = [false, true];
  for (const id of VIEW_IDS) {
    if (id === "pipeline") continue;
    const viewData = datasets[id] ?? {};
    const hyList: SafetyHygiene[] =
      id === "safety" ? ["all", "interactive"] : ["all"];
    for (const mode of modes) {
      for (const useRetainedSafety of retainedFlags) {
        for (const hygiene of hyList) {
          const queries = viewQueriesFor(id, mode, {
            useRetainedSafety,
            hygiene,
          });
          registerViewVariant(table, viewData, queries, mode);
        }
      }
    }
  }
}

function filterSessionPage(rows: Row[], params: Record<string, string>): Row[] {
  const offset = Number(params["offset"] ?? 0);
  const limit = Number(params["limit"] ?? 50);
  const outcome = params["outcome"] ?? "";
  const signalType = params["signal_type"] ?? "";
  const family = params["event_family"] ?? "";
  const tier = params["exposure_tier"] ?? "";
  const filtered = rows.filter((row) => {
    if (outcome && row["outcome"] !== outcome) return false;
    if (signalType && row["signal_type"] !== signalType) return false;
    if (family && row["event_family"] !== family) return false;
    if (tier && row["exposure_tier"] !== tier) return false;
    return true;
  });
  return filtered.slice(offset, offset + limit);
}

function registerSessionQueries(table: Map<string, Handler>): void {
  registerSql(table, SESSION_BOUNDS_QUERY, () => [
    { first_ts: "2026-12-12 10:00:00", last_ts: "2026-12-12 10:15:00" },
  ]);
  registerSql(table, SESSION_PREDATES_SNAPSHOT_QUERY, () => [{ predates: 0 }]);

  for (const [name, sql] of Object.entries(SESSION_QUERIES)) {
    registerSql(table, sql, (params) => {
      const data = buildSessionData(
        params["harness"] ?? "oh-my-pi",
        params["session"] ?? "",
      );
      return data[name] ?? [];
    });
  }

  const pageSpecs = [
    ["calls", SESSION_CALLS_PAGE_QUERIES],
    ["signals", SESSION_SIGNALS_PAGE_QUERIES],
    ["safety", SESSION_SAFETY_PAGE_QUERIES],
  ] as const;

  for (const [key, queries] of pageSpecs) {
    registerSql(table, queries.rows, (params) => {
      const data = buildSessionData(
        params["harness"] ?? "oh-my-pi",
        params["session"] ?? "",
      );
      const stressed = augmentStressSessionRows(data[key] ?? [], key);
      return filterSessionPage(stressed, params);
    });
    registerSql(table, queries.total, (params) => {
      const data = buildSessionData(
        params["harness"] ?? "oh-my-pi",
        params["session"] ?? "",
      );
      const stressed = augmentStressSessionRows(data[key] ?? [], key);
      return [{ n: stressed.length }];
    });
  }
}

function matchDynamicSafety(
  sql: string,
  datasets: Record<string, Record<string, Row[]>>,
  params: Record<string, string>,
): Row[] | null {
  if (sql.includes("AS floor_day")) return [{ floor_day: "2026-11-28" }];
  if (sql.includes("AS secret_per_1k_calls")) {
    return applyCommonFilters(datasets["safety"]?.["summary"] ?? [], params);
  }
  if (sql.includes("AS compromise_events")) {
    return applyCommonFilters(datasets["safety"]?.["by_kind"] ?? [], params);
  }
  return null;
}

export function createFixtureQuery(): Query {
  const registry = buildFixtureRegistry();
  const facets = buildFacetData();
  const refreshers = buildRefresherRows();
  const datasets = buildViewDatasets();
  const table = new Map<string, Handler>();

  registerSql(table, REFRESHERS, () => refreshers);
  for (const [name, sql] of Object.entries(FACET_QUERIES)) {
    registerSql(table, sql, () => facets[name] ?? []);
  }
  registerViewQueries(table, datasets);
  registerSessionQueries(table);

  return async (sql, params = {}) => {
    if (shouldInjectFault(sql)) {
      throw new Error("Synthetic fault injection timeout");
    }
    const regRows = matchRegistry(registry, sql);
    if (regRows !== null) return regRows;
    const exact = table.get(sql);
    if (exact) return exact(params);
    return (
      matchDynamicSafety(sql, datasets, params) ??
      matchPipelineQuery(sql, registry, params) ??
      []
    );
  };
}
