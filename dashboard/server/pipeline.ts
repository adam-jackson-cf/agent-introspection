import type {
  Contribution,
  ContributionState,
  Contributions,
  Harness,
  Registry,
  RouteSource,
  Row,
  SignalRoute,
} from "../src/contracts";
import { HARNESSES } from "../src/contracts";
import { HARNESS_LABEL } from "../src/harnesses.generated";
import { enabledHarnesses, isHidden } from "../src/harness-scope";
import {
  batch,
  batchSettled,
  live,
  shortMessage,
  type Query,
} from "./clickhouse";
import {
  ENABLED_HARNESSES,
  HARNESS_FILTER,
  inWindow,
  probeExecError,
} from "./views";
import {
  AFTER_CUTOFF,
  HOME_PATH,
  PIPELINE_RAW_SPOOL,
  spoolExceptions,
  spoolSummary,
  withDelivery,
} from "./record-route";

type Params = Record<string, string>;
export type RouteCounts = {
  total: Map<string, Map<string, number>>;
  unexplained: Map<string, Map<string, number>>;
  first: Map<string, Map<string, string>>;
};

const START = "{start:DateTime64(3, 'UTC')}";
const WINDOW = `ts >= ${START} AND ts < {end:DateTime64(3, 'UTC')}`;
const ROUTE_LOOKBACK_DAYS = 90;
const SOURCES: RouteSource[] = ["spans", "logs", "hooks"];
const SOURCE_RELATION: Record<RouteSource, string> = {
  spans: "introspection.spans FINAL",
  logs: "introspection.logs FINAL",
  hooks: "introspection.hook_rows",
};
const NAME_COLUMN: Record<RouteSource, string> = {
  spans: "name",
  logs: "event_name",
  hooks: "event_type",
};
const CREDENTIAL_FORBIDDEN_KEYS =
  "'email', 'extensionPath', 'err', 'access', 'refresh', 'access_token', 'refresh_token', 'id_token', 'authorization', 'api_key', 'secret', 'password'";
const FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;
const SPAN_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'arguments', 'output', 'content', 'user.email', 'user.account_id', 'user.account_uuid', 'user.id', 'organization.id', 'gen_ai.tool.description', 'pi.gen_ai.tool.call.intent', 'omp.gen_ai.tool.call.intent', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'server.address', 'dockerfile', 'context', 'exception.stacktrace', ${CREDENTIAL_FORBIDDEN_KEYS}]`;
const HOOK_FORBIDDEN_KEYS = `['prompt', 'user_prompt', 'tool_input', 'tool_response', 'arguments', 'output', 'content', 'message', 'body', 'prompt_text', 'response', 'sessionFile', 'rolloutPath', 'cwd', ${CREDENTIAL_FORBIDDEN_KEYS}]`;

const routePredicates = (registry: Registry, source: RouteSource) => {
  const unique = new Map<string, string>();
  for (const route of registry.routes)
    if (route.source === source) unique.set(route.route, route.match);
  return [...unique];
};

const strayCondition = (registry: Registry, source: RouteSource): string => {
  const strays = registry.strays.filter((stray) => stray.source === source);
  return strays.length === 0
    ? "0"
    : strays
        .map((stray) => `(harness = '${stray.harness}' AND (${stray.match}))`)
        .join(" OR ");
};

export function routeCountQueries(registry: Registry): Record<string, string> {
  const queries: Record<string, string> = {};
  for (const source of SOURCES) {
    const predicates = routePredicates(registry, source);
    if (predicates.length === 0) continue;
    const stray = strayCondition(registry, source);
    const columns = predicates.flatMap(([, match], index) => [
      `countIf((${match}) AND ts >= ${START}) AS t${index}`,
      `countIf((${match}) AND ts >= ${START} AND NOT (${stray})) AS u${index}`,
      `if(countIf((${match}) AND ts < ${START}) = 0, toString(toDate(minIf(ts, ${match}))), '') AS f${index}`,
    ]);
    queries[source] =
      `SELECT harness, ${columns.join(", ")} FROM ${SOURCE_RELATION[source]} WHERE ts >= ${START} - INTERVAL ${ROUTE_LOOKBACK_DAYS} DAY AND ts < {end:DateTime64(3, 'UTC')} GROUP BY harness`;
  }
  return queries;
}

function harnessCounts(rows: Row[], index: number) {
  const totals = new Map<string, number>();
  const rest = new Map<string, number>();
  const first = new Map<string, string>();
  for (const row of rows) {
    totals.set(String(row["harness"]), Number(row[`t${index}`]));
    rest.set(String(row["harness"]), Number(row[`u${index}`]));
    const day = String(row[`f${index}`] ?? "");
    if (Number(row[`t${index}`]) > 0 && day !== "")
      first.set(String(row["harness"]), day);
  }
  return [totals, rest, first] as const;
}

export function countsFromRows(
  registry: Registry,
  rows: Record<string, Row[]>,
): RouteCounts {
  const total = new Map<string, Map<string, number>>();
  const unexplained = new Map<string, Map<string, number>>();
  const first = new Map<string, Map<string, string>>();
  for (const source of SOURCES)
    routePredicates(registry, source).forEach(([route], index) => {
      const [totals, rest, days] = harnessCounts(rows[source] ?? [], index);
      total.set(route, totals);
      unexplained.set(route, rest);
      first.set(route, days);
    });
  return { total, unexplained, first };
}

export async function routeCounts(
  query: Query,
  registry: Registry,
  params: Params,
): Promise<RouteCounts> {
  return countsFromRows(
    registry,
    await batch(query, routeCountQueries(registry), params),
  );
}

const routeOf = (registry: Registry, signal: string, harness: string) =>
  registry.support.find(
    (entry) => entry.signal === signal && entry.harness === harness,
  );

export type CoverageState =
  | "healthy"
  | "idle"
  | "possible break"
  | "no events"
  | "not emitted"
  | "not applicable"
  | "stray (explained)"
  | "stray (unexplained)"
  | "not in use"
  | "not in use, rows present";

const harnessesWithRows = (registry: Registry, counts: RouteCounts) => {
  const active = new Set<string>();
  for (const route of registry.routes)
    if ((counts.total.get(route.route)?.get(route.harness) ?? 0) > 0)
      active.add(route.harness);
  return active;
};

const hasRoute = (registry: Registry, route: string, harness: Harness) =>
  registry.routes.some(
    (candidate: SignalRoute) =>
      candidate.route === route && candidate.harness === harness,
  );

function foreignCounts(
  registry: Registry,
  counts: RouteCounts,
  signalRoutes: Set<string>,
  own: { route: string; harness: Harness },
): { foreign: number; unexplained: number } {
  let foreign = 0;
  let unexplained = 0;
  const others = [...signalRoutes].filter(
    (route) => route !== own.route && !hasRoute(registry, route, own.harness),
  );
  for (const route of others) {
    foreign += counts.total.get(route)?.get(own.harness) ?? 0;
    unexplained += counts.unexplained.get(route)?.get(own.harness) ?? 0;
  }
  return { foreign, unexplained };
}

type CellCounts = { own: number; foreign: number; unexplained: number };

function notApplicableState(cell: CellCounts): CoverageState {
  if (cell.unexplained > 0 || cell.own > 0) return "stray (unexplained)";
  return cell.foreign > 0 ? "stray (explained)" : "not applicable";
}

function silentState(
  registry: Registry,
  support: Registry["support"][number],
  harness: Harness,
  active: Set<string>,
): CoverageState {
  if (!active.has(harness)) return "idle";
  const expectsEvents = registry.routes.some(
    (route) =>
      route.route === support.route &&
      route.harness === harness &&
      route.expect === "events",
  );
  return expectsEvents ? "no events" : "possible break";
}

function coverageState(
  registry: Registry,
  support: Registry["support"][number],
  harness: Harness,
  active: Set<string>,
  cell: CellCounts,
): CoverageState {
  if (support.alignment === "not applicable") return notApplicableState(cell);
  if (support.alignment === "not emitted") {
    if (cell.own > 0 || cell.unexplained > 0) return "stray (unexplained)";
    if (cell.foreign > 0) return "stray (explained)";
    return "not emitted";
  }
  if (cell.own > 0)
    return cell.unexplained > 0 ? "stray (unexplained)" : "healthy";
  return silentState(registry, support, harness, active);
}

const ownRows = (
  counts: RouteCounts,
  support: Registry["support"][number],
  harness: Harness,
) =>
  support.route === ""
    ? 0
    : (counts.total.get(support.route)?.get(harness) ?? 0);

const CHIP_STATE: Partial<Record<CoverageState, ContributionState>> = {
  healthy: "rows",
  "stray (unexplained)": "rows",
  idle: "no activity",
  "possible break": "route missing",
  "no events": "no events",
  "not emitted": "not applicable",
  "not applicable": "not applicable",
  "stray (explained)": "not applicable",
};

function chip(
  registry: Registry,
  counts: RouteCounts,
  support: Registry["support"][number],
  active: Set<string>,
): Contribution {
  const harness = support.harness;
  const own = ownRows(counts, support, harness);
  if (
    support.alignment === "not applicable" ||
    support.alignment === "not emitted"
  )
    return { state: "not applicable", rows: own, from: null };
  if (own === 0)
    return {
      state: CHIP_STATE[silentState(registry, support, harness, active)]!,
      rows: 0,
      from: null,
    };
  const from = counts.first.get(support.route)?.get(harness) ?? null;
  return { state: "rows", rows: own, from };
}

export function contributions(
  registry: Registry,
  counts: RouteCounts,
): Contributions {
  const active = harnessesWithRows(registry, counts);
  const enabled = enabledHarnesses(registry);
  const result: Contributions = {};
  for (const signal of registry.signals) {
    if (signal.scope !== "harness") continue;
    if (isHidden(registry, signal.signal)) continue;
    const perHarness: Partial<Record<Harness, Contribution>> = {};
    for (const harness of enabled) {
      const support = routeOf(registry, signal.signal, harness);
      if (support)
        perHarness[harness] = chip(registry, counts, support, active);
    }
    result[signal.signal] = perHarness;
  }
  return result;
}

export function coverageGrid(registry: Registry, counts: RouteCounts): Row[] {
  const active = harnessesWithRows(registry, counts);
  const enabled = new Set<string>(enabledHarnesses(registry));
  const rows: Row[] = [];
  for (const signal of registry.signals) {
    if (signal.scope !== "harness" || isHidden(registry, signal.signal))
      continue;
    const signalRoutes = new Set(
      registry.support
        .filter((entry) => entry.signal === signal.signal && entry.route)
        .map((entry) => entry.route),
    );
    for (const harness of HARNESSES) {
      const support = routeOf(registry, signal.signal, harness);
      if (!support) continue;
      const own = ownRows(counts, support, harness);
      const { foreign, unexplained } = foreignCounts(
        registry,
        counts,
        signalRoutes,
        { route: support.route, harness },
      );
      const state: CoverageState = !enabled.has(harness)
        ? own > 0
          ? "not in use, rows present"
          : "not in use"
        : coverageState(registry, support, harness, active, {
            own,
            foreign,
            unexplained,
          });
      rows.push({
        signal: signal.signal,
        title: signal.title,
        view: signal.view,
        harness,
        alignment: support.alignment,
        route: support.route,
        own,
        foreign,
        unexplained,
        state,
      });
    }
  }
  return rows;
}

const SELECTED = "({harness:String} = '' OR harness = {harness:String})";

const unroutedParts = (registry: Registry) =>
  SOURCES.map((source) => {
    const claimed = registry.routes
      .filter((route) => route.source === source)
      .map((route) => `(harness = '${route.harness}' AND (${route.match}))`);
    return `SELECT '${source}' AS source, harness, toString(${NAME_COLUMN[source]}) AS name, count() AS n,
    toString(max(ts)) AS last_seen,
    toUInt8(max(ts) >= now64(3) - INTERVAL 7 DAY) AS active_7d
FROM ${SOURCE_RELATION[source]}
WHERE ${WINDOW} AND ${SELECTED} AND NOT (${claimed.join(" OR ") || "0"}) AND NOT (${strayCondition(registry, source)})
GROUP BY harness, name`;
  }).join(" UNION ALL ");

const UNROUTED_LIMIT = 40;

export const unroutedQuery = (registry: Registry): string =>
  `SELECT * FROM (${unroutedParts(registry)}) ORDER BY active_7d DESC, n DESC LIMIT ${UNROUTED_LIMIT}`;

export const unroutedTotalsQuery = (registry: Registry): string =>
  `SELECT harness, count() AS names, sum(n) AS rows, countIf(active_7d = 1) AS active_names, sumIf(n, active_7d = 1) AS active_rows FROM (${unroutedParts(registry)}) GROUP BY harness`;

const LOADER_STALE =
  "exception != '' OR (next_refresh_time > toDateTime('1970-01-02 00:00:00', 'UTC') AND ((status NOT IN ('Running', 'WaitingForDependencies') AND now() > next_refresh_time + INTERVAL 2 MINUTE) OR (status IN ('Running', 'WaitingForDependencies') AND last_success_time > toDateTime('1970-01-02 00:00:00', 'UTC') AND now() > next_refresh_time + INTERVAL 5 MINUTE)))";

export const LOADERS = `SELECT view, toString(status) AS status, toString(last_success_time) AS last_success,
    dateDiff('second', last_success_time, now()) AS age_seconds,
    toUInt8(${LOADER_STALE}) AS stale,
    written_rows,
    toUInt8(exception != '') AS refresh_error,
    extract(exception, '^Code: ([0-9]{1,5})[.]') AS error_code,
    extract(exception, 'maximum: ([0-9]{1,8}(?:[.][0-9]{1,3})? [KMG]iB)') AS memory_limit,
    extract(exception, 'attempt to allocate chunk of ([0-9]{1,8}(?:[.][0-9]{1,3})? [KMG]iB)') AS memory_request,
    toString(last_refresh_time) AS last_attempt,
    toString(next_refresh_time) AS next_attempt
FROM system.view_refreshes WHERE database = 'introspection' ORDER BY view`;

const LOADER_SUMMARY = `SELECT count() AS total, countIf(stale = 1) AS failing, total - failing AS ok
FROM (SELECT toUInt8(${LOADER_STALE}) AS stale FROM system.view_refreshes WHERE database = 'introspection')`;

const FRESHNESS_CTES = `WITH
    facts AS (
        SELECT 'spans' AS source, harness, max(ts) AS latest, toUInt8(1) AS present FROM introspection.spans
        WHERE ts > now() - INTERVAL 1 DAY GROUP BY harness
        UNION ALL
        SELECT 'logs', harness, max(ts), toUInt8(1) FROM introspection.logs
        WHERE ts > now() - INTERVAL 1 DAY GROUP BY harness
        UNION ALL
        SELECT 'hooks',
            multiIf(producer = 'omp', 'oh-my-pi', producer = 'agy', 'antigravity-cli', producer != '', producer, 'agent-introspection'),
            max(occurred_at),
            toUInt8(1)
        FROM introspection.hook_events
        WHERE occurred_at > now() - INTERVAL 1 DAY GROUP BY 2
        UNION ALL
        SELECT 'canonical_events', harness, max(ts), toUInt8(1) FROM introspection.canonical_events
        WHERE ts > now() - INTERVAL 1 DAY AND harness != '' GROUP BY harness
    ),
    raw AS (
        SELECT source, harness, latest
        FROM introspection.pipeline_raw_freshness
    ),
    fresh AS (
SELECT r.source AS source, r.harness AS harness, toString(r.latest) AS source_latest,
    -- An unmatched join yields a default, not a timestamp: report no facts, never a lag.
    toUInt8(ifNull(f.present, 0) = 0) AS facts_missing,
    if(facts_missing = 1, NULL, toString(f.latest)) AS fact_latest,
    if(facts_missing = 1, NULL, greatest(dateDiff('second', f.latest, r.latest), 0)) AS lag_seconds,
    dateDiff('second', r.latest, now()) AS source_age_seconds
FROM raw AS r LEFT JOIN facts AS f ON f.source = r.source AND f.harness = r.harness
    )`;

const FRESHNESS = `${FRESHNESS_CTES}
SELECT * FROM fresh WHERE ${SELECTED} ORDER BY harness, source`;

const FRESHNESS_SUMMARY = `${FRESHNESS_CTES}
SELECT count() AS sources, countIf(facts_missing = 1) AS missing_facts,
    if(count() > 0, max(ifNull(lag_seconds, 0)), NULL) AS max_lag_seconds
FROM fresh WHERE ${SELECTED}`;

const USAGE_SNAPSHOT_WATERMARK =
  "coalesce((SELECT toDateTime64(last_success_time, 3, 'UTC') - INTERVAL 5 MINUTE FROM system.view_refreshes WHERE database = 'introspection' AND view = 'refresh_usage_events_recent' AND last_success_time > toDateTime('1970-01-02 00:00:00', 'UTC') LIMIT 1), now64(3) - INTERVAL 10 MINUTE)";
const PARITY_WINDOW_END = `least({end:DateTime64(3, 'UTC')}, now64(3) - INTERVAL 10 MINUTE, ${USAGE_SNAPSHOT_WATERMARK})`;
const PARITY_WINDOW_START = `greatest({start:DateTime64(3, 'UTC')}, ${PARITY_WINDOW_END} - INTERVAL 7 DAY)`;
const PARITY_CTES = `WITH
    raw AS (
        SELECT
            harness,
            toUInt64(sum(operations)) AS operations,
            toFloat64(sum(input)) AS input,
            toFloat64(sum(cached)) AS cached,
            toFloat64(sum(output)) AS output
        FROM introspection.pipeline_raw_parity
        WHERE ts >= ${PARITY_WINDOW_START} AND ts < ${PARITY_WINDOW_END}
        GROUP BY harness
    ),
    facts AS (
        SELECT harness, count() AS operations, sum(input_tokens) AS input, sum(cached_input) AS cached,
            sum(output_tokens) AS output
        FROM introspection.usage_events_snapshot
        WHERE ts >= ${PARITY_WINDOW_START} AND ts < ${PARITY_WINDOW_END}
        GROUP BY harness
    ),
    checked AS (
SELECT toString(${PARITY_WINDOW_START}) AS window_start, toString(${PARITY_WINDOW_END}) AS window_end,
    -- A full join also checks harnesses present only in facts; a missing side counts as 0.
    if(r.harness != '', r.harness, f.harness) AS harness,
    ifNull(r.operations, 0) AS raw_operations, ifNull(f.operations, 0) AS fact_operations,
    ifNull(r.input, 0) AS raw_input, ifNull(f.input, 0) AS fact_input,
    ifNull(r.cached, 0) AS raw_cached, ifNull(f.cached, 0) AS fact_cached,
    ifNull(r.output, 0) AS raw_output, ifNull(f.output, 0) AS fact_output,
    toUInt8(raw_operations = fact_operations AND raw_input = fact_input
        AND raw_cached = fact_cached AND raw_output = fact_output) AS ok
FROM raw AS r FULL OUTER JOIN facts AS f ON f.harness = r.harness
WHERE raw_operations > 0 OR fact_operations > 0
    )`;

export const PARITY = `${PARITY_CTES}
SELECT * FROM checked WHERE ${SELECTED} ORDER BY harness`;

const PARITY_SUMMARY = `${PARITY_CTES}
SELECT count() AS harnesses, countIf(ok = 1) AS matching,
    if(count() > 0, concat(substring(toString(${PARITY_WINDOW_START}), 1, 16), ' → ',
        substring(toString(${PARITY_WINDOW_END}), 1, 16), ' UTC'), '') AS window_label
FROM checked WHERE ${SELECTED}`;

type RecombinationSpec = {
  table: string;
  ts?: string;
  timeFilter?: string;
  measures: string[];
};

const RECOMBINATION: Record<string, RecombinationSpec> = {
  usage: {
    table: "introspection.usage_events_snapshot",
    ts: "ts",
    measures: [
      "count() AS operations",
      "sum(input_tokens) AS input",
      "sum(cached_input) AS cached",
      "sum(output_tokens) AS output",
      "uniqExact(harness, session_id) AS sessions",
    ],
  },
  diagnostics: {
    table: "introspection.task_diagnostics_snapshot",
    ts: "start_ts",
    measures: [
      "count() AS tasks",
      "countIf(is_structural_clean = 1) AS structural_clean_tasks",
      "countIf(edited_source_code = 1) AS edited_source_tasks",
      "countIf(edited_source_code = 1 AND verified_after_last_edit = 1) AS verified_tasks",
      "countIf(coalesce(errored, 0) = 1) AS errored_tasks",
      "countIf(coalesce(interrupted, 0) = 1) AS interrupted_tasks",
    ],
  },
  rollups: {
    table: "introspection.daily_anchor_rollups FINAL",
    timeFilter:
      "date >= toDate({start:DateTime64(3, 'UTC')}) AND date <= toDate({end:DateTime64(3, 'UTC')} - INTERVAL 1 SECOND)",
    measures: [
      "toUInt64(sum(tasks)) AS tasks",
      "toUInt64(sum(tool_calls)) AS tool_calls",
      "toUInt64(sum(failed_tool_calls)) AS failed_tool_calls",
      "toUInt64(sum(edited_source_tasks)) AS edited_source_tasks",
      "toUInt64(sum(verified_tasks)) AS verified_tasks",
    ],
  },
  tools: {
    table: "introspection.tool_calls_snapshot",
    ts: "ts",
    measures: [
      "count() AS calls",
      "countIf(outcome = 'failed') AS failed",
      "countIf(outcome IN ('succeeded', 'failed', 'aborted')) AS explicit",
    ],
  },
  provider: {
    table: "introspection.model_calls_snapshot",
    ts: "ts",
    measures: ["count() AS calls", "countIf(outcome = 'failed') AS failed"],
  },
};

const measureNames = (measures: string[]) =>
  measures.map((measure) => measure.split(" AS ")[1]!);

export function recombinationQueries(): Record<string, string> {
  const queries: Record<string, string> = {};
  for (const [check, spec] of Object.entries(RECOMBINATION)) {
    const timeWhere =
      spec.timeFilter ??
      `${spec.ts} >= {start:DateTime64(3, 'UTC')} AND ${spec.ts} < {end:DateTime64(3, 'UTC')}`;
    const where = `${timeWhere} AND harness IN ${ENABLED_HARNESSES}`;
    queries[`${check}:all`] =
      `SELECT ${spec.measures.join(", ")} FROM ${spec.table} WHERE ${where}`;
    queries[`${check}:harness`] =
      `SELECT harness, ${spec.measures.join(", ")} FROM ${spec.table} WHERE ${where} GROUP BY harness`;
  }
  return queries;
}

const sumMeasure = (grouped: Row[], name: string): number =>
  grouped.reduce((total, row) => total + Number(row[name] ?? 0), 0);

export function recombine(
  results: Record<string, Row[]>,
  errors: Record<string, string> = {},
): Row[] {
  const rows: Row[] = [];
  for (const [check, spec] of Object.entries(RECOMBINATION)) {
    if (`${check}:all` in errors || `${check}:harness` in errors) continue;
    const all = results[`${check}:all`] ?? [];
    const grouped = results[`${check}:harness`] ?? [];
    for (const name of measureNames(spec.measures)) {
      const direct = Number(all[0]?.[name] ?? 0);
      const summed = sumMeasure(grouped, name);
      rows.push({
        check,
        measure: name,
        all: direct,
        sum_of_harnesses: summed,
        harnesses: grouped.length,
        ok: Math.abs(direct - summed) < 1e-6,
      });
    }
  }
  return rows.toSorted((a, b) =>
    `${a["check"]}${a["measure"]}`.localeCompare(
      `${b["check"]}${b["measure"]}`,
    ),
  );
}

const END_PARAM = "{end:DateTime64(3, 'UTC')}";

const SPAN_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${SPAN_FORBIDDEN_KEYS})`;
const SPAN_LONG_STATUS_PRED =
  "lengthUTF8(status_message) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const SPAN_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(name, ${HOME_PATH}) OR match(status_message, ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const LOG_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${FORBIDDEN_KEYS})`;
const LOG_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['x.failure_signature']) > 160 OR arrayExists((k, v) -> k != 'x.targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const LOG_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['x.workdir'], ${HOME_PATH}) OR match(attrs_string['x.targets'], ${HOME_PATH}) OR match(attrs_string['x.failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const HOOK_FORBIDDEN_PRED = `hasAny(mapKeys(attrs_string), ${HOOK_FORBIDDEN_KEYS})`;
const HOOK_LONG_STATUS_PRED =
  "lengthUTF8(attrs_string['failure_signature']) > 160 OR arrayExists((k, v) -> k != 'targets' AND lengthUTF8(v) > 512, mapKeys(attrs_string), mapValues(attrs_string))";
const HOOK_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(attrs_string['workdir'], ${HOME_PATH}) OR match(attrs_string['targets'], ${HOME_PATH}) OR match(attrs_string['failure_signature'], ${HOME_PATH}) OR arrayExists((k, v) -> k != 'agent_name' AND match(v, ${HOME_PATH}), mapKeys(attrs_string), mapValues(attrs_string)))`;

const CANONICAL_FORBIDDEN_PRED = `hasAny(arrayConcat(JSONExtractKeys(payload_json), JSONExtractKeys(payload_json, 'payload'), JSONExtractKeys(payload_json, 'attrs')), ${HOOK_FORBIDDEN_KEYS})`;
const CANONICAL_LONG_STATUS_PRED =
  "lengthUTF8(JSONExtractString(payload_json, 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'status_message')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'failure_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'error_signature')) > 160 OR lengthUTF8(JSONExtractString(payload_json, 'payload', 'status_message')) > 160 OR arrayExists(k -> k NOT IN ('targets', 'prompt_text') AND lengthUTF8(JSONExtractString(payload_json, 'attrs', k)) > 512, JSONExtractKeys(payload_json, 'attrs'))";
const CANONICAL_HOME_PATH_PRED = `${AFTER_CUTOFF} AND (match(workdir, ${HOME_PATH}) OR match(payload_json, ${HOME_PATH}))`;

const sanitizationTables = (windowed: boolean): string => {
  const harnessPred = `({harness:String} = '' OR harness = {harness:String})`;
  const hookHarnessPred = `({harness:String} = '' OR multiIf(producer = 'omp', 'oh-my-pi', producer = 'agy', 'antigravity-cli', producer) = {harness:String})`;
  const spansWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM} AND ${harnessPred}`
    : `WHERE ${harnessPred}`;
  const logsWhere = spansWhere;
  const hooksWhere = windowed
    ? `WHERE occurred_at >= ${START} AND occurred_at < ${END_PARAM} AND ${hookHarnessPred}`
    : `WHERE ${hookHarnessPred}`;
  const canonicalWhere = spansWhere;
  const rawSanitizationWhere = windowed
    ? `WHERE ts >= ${START} AND ts < ${END_PARAM}`
    : "";
  return `SELECT 'spans' AS source, count() AS rows,
    countIf(${SPAN_FORBIDDEN_PRED}) AS forbidden_keys,
    countIf(${SPAN_LONG_STATUS_PRED}) AS long_status,
    countIf(${SPAN_HOME_PATH_PRED}) AS home_paths
FROM introspection.spans FINAL
${spansWhere}
UNION ALL
SELECT 'logs', count(), countIf(${LOG_FORBIDDEN_PRED}),
    countIf(${LOG_LONG_STATUS_PRED}),
    countIf(${LOG_HOME_PATH_PRED})
FROM introspection.logs FINAL
${logsWhere}
UNION ALL
SELECT 'hook_events', count(), countIf(${HOOK_FORBIDDEN_PRED}),
    countIf(${HOOK_LONG_STATUS_PRED}),
    countIf(${HOOK_HOME_PATH_PRED})
FROM introspection.hook_events FINAL
${hooksWhere}
UNION ALL
SELECT 'canonical_events', count(), countIf(${CANONICAL_FORBIDDEN_PRED}),
    countIf(${CANONICAL_LONG_STATUS_PRED}),
    countIf(${CANONICAL_HOME_PATH_PRED})
FROM introspection.canonical_events FINAL
${canonicalWhere}
UNION ALL
-- Aggregate-only SQL SECURITY DEFINER view over raw SigNoz hook/spool logs (zero raw bodies exposed).
SELECT 'signoz_hook_logs',
    toUInt64(sum(rows)),
    toUInt64(sum(forbidden_keys)),
    toUInt64(sum(long_status)),
    toUInt64(sum(home_paths))
FROM introspection.pipeline_raw_sanitization
${rawSanitizationWhere}`;
};

const sanitizationQuery = (
  windowed: boolean,
): string => `SELECT source, sum(rows) AS rows, sum(forbidden_keys) AS forbidden_keys,
    sum(long_status) AS long_status, sum(home_paths) AS home_paths, sum(violations) AS violations
FROM (
    SELECT source, rows, forbidden_keys, long_status, home_paths,
        forbidden_keys + long_status + home_paths AS violations
    FROM (${sanitizationTables(windowed)})
) GROUP BY ROLLUP(source)
ORDER BY indexOf(['spans', 'logs', 'hook_events', 'canonical_events', 'signoz_hook_logs'], source)
SETTINGS max_threads = 2`;

const SANITIZATION = sanitizationQuery(false);
const SANITIZATION_WINDOWED = sanitizationQuery(true);

export const SANITIZATION_BY_HARNESS = `WITH
    codex_hook_harnesses AS (
        SELECT attrs_string['conversation.id'] AS session_id, any(harness) AS codex_harness
        FROM introspection.logs FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
            AND harness IN ('codex-app-server', 'codex_cli_rs', 'codex_exec')
            AND attrs_string['conversation.id'] != ''
        GROUP BY session_id
    ),
    per_source AS (
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${SPAN_FORBIDDEN_PRED}) OR (${SPAN_LONG_STATUS_PRED}) OR (${SPAN_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${SPAN_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${SPAN_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${SPAN_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.spans FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            harness,
            count() AS src_rows,
            countIf(NOT ((${LOG_FORBIDDEN_PRED}) OR (${LOG_LONG_STATUS_PRED}) OR (${LOG_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${LOG_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${LOG_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${LOG_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.logs FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            multiIf(
                h.producer = 'omp', 'oh-my-pi',
                h.producer = 'claude-code', 'claude-code',
                h.producer = 'antigravity-cli', 'antigravity-cli',
                h.producer = 'codex' AND coalesce(c.codex_harness, '') != '', coalesce(c.codex_harness, ''),
                h.producer = 'codex', 'unresolved',
                if(h.producer != '', h.producer, 'unresolved')
            ) AS harness,
            count() AS src_rows,
            countIf(NOT ((${HOOK_FORBIDDEN_PRED}) OR (${HOOK_LONG_STATUS_PRED}) OR (${HOOK_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${HOOK_FORBIDDEN_PRED}) AS src_forbidden_keys,
            countIf(${HOOK_LONG_STATUS_PRED}) AS src_status_over_limit,
            countIf(${HOOK_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.hook_events AS h FINAL
        LEFT JOIN codex_hook_harnesses AS c
            ON h.producer = 'codex' AND c.session_id = h.session_id
        WHERE h.occurred_at >= ${START} AND h.occurred_at < ${END_PARAM}
        GROUP BY harness
        UNION ALL
        SELECT
            if(harness != '', harness, 'unresolved') AS harness,
            count() AS src_rows,
            countIf(NOT ((${CANONICAL_FORBIDDEN_PRED}) OR (${CANONICAL_HOME_PATH_PRED}))) AS src_clean_rows,
            countIf(${CANONICAL_FORBIDDEN_PRED}) AS src_forbidden_keys,
            toUInt64(0) AS src_status_over_limit,
            countIf(${CANONICAL_HOME_PATH_PRED}) AS src_home_paths
        FROM introspection.canonical_events FINAL
        WHERE ts >= ${START} AND ts < ${END_PARAM}
        GROUP BY harness
    ),
    agg AS (
        SELECT
            s.harness AS harness,
            toUInt64(sum(s.src_rows)) AS total_rows,
            toUInt64(sum(s.src_clean_rows)) AS total_clean_rows,
            toUInt64(sum(s.src_forbidden_keys)) AS total_forbidden_keys,
            toUInt64(sum(s.src_status_over_limit)) AS total_status_over_limit,
            toUInt64(sum(s.src_home_paths)) AS total_home_paths
        FROM per_source AS s
        WHERE ({harness:String} = '' OR s.harness = {harness:String})
        GROUP BY s.harness
    )
SELECT
    a.harness AS harness,
    a.total_rows AS rows,
    a.total_clean_rows AS clean_rows,
    a.total_forbidden_keys AS forbidden_keys,
    a.total_status_over_limit AS status_over_limit,
    a.total_home_paths AS home_paths,
    toUInt64(a.total_forbidden_keys + a.total_status_over_limit + a.total_home_paths) AS violations,
    if(a.total_rows > 0, round(100.0 * toFloat64(a.total_clean_rows) / toFloat64(a.total_rows), 2), NULL) AS clean_rate
FROM agg AS a
ORDER BY violations DESC, rows DESC, harness
SETTINGS max_threads = 2`;

const UNEXPLAINED: Record<string, true> = {
  "possible break": true,
  "stray (unexplained)": true,
  "not in use, rows present": true,
};

const coverageSummary = (rows: Row[]): Row => ({
  cells: rows.length,
  unexplained: rows.filter((row) => UNEXPLAINED[String(row["state"])] === true)
    .length,
});

const STATE_DEFINITIONS: Record<CoverageState, string> = {
  healthy: "The route has rows and no unexplained rows elsewhere.",
  "no events": "No rows; this route only has rows when a rare event happens.",
  idle: "No rows because the harness produced nothing in the window.",
  "not emitted":
    "The harness does not emit this signal yet (known harness gap).",
  "not applicable":
    "The harness does not produce this signal, and no rows exist.",
  "stray (explained)":
    "Rows on another harness's route that a registered stray explains.",
  "possible break":
    "The harness is active and should have rows on this route, but has none.",
  "stray (unexplained)": "Rows on a route that no registered stray explains.",
  "not in use": "This machine does not enable the harness.",
  "not in use, rows present":
    "The harness is not enabled here, but its route still has rows.",
};

const coverageStates = (rows: Row[]): Row[] =>
  (Object.keys(STATE_DEFINITIONS) as CoverageState[]).map((state) => ({
    state,
    cells: rows.filter((row) => row["state"] === state).length,
    definition: STATE_DEFINITIONS[state],
  }));

function coverageByView(registry: Registry, rows: Row[]): Row[] {
  const views = [...new Set(rows.map((row) => String(row["view"])))];
  return views.map((view) => {
    const cells = rows.filter((row) => row["view"] === view);
    return {
      view,
      view_title:
        registry.signals.find((entry) => entry.view === view)?.view_title ??
        view,
      cells: cells.length,
      healthy: cells.filter((row) => row["state"] === "healthy").length,
      unexplained: coverageSummary(cells)["unexplained"],
    };
  });
}

const unroutedSummary = (totals: Row[]): Row => ({
  names: totals.reduce((sum, row) => sum + Number(row["names"] ?? 0), 0),
  rows: totals.reduce((sum, row) => sum + Number(row["rows"] ?? 0), 0),
  active_names: totals.reduce(
    (sum, row) => sum + Number(row["active_names"] ?? 0),
    0,
  ),
  active_rows: totals.reduce(
    (sum, row) => sum + Number(row["active_rows"] ?? 0),
    0,
  ),
});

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

const decorateLoaders = (rows: Row[]): Row[] =>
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

const decorateFreshness = (rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, lag_status: classifyFactLag(row) }));

const decorateHostParity = (rows: Row[]): Row[] =>
  rows.map((row) => ({ ...row, parity_status: classifyHostParity(row) }));

const joinLabels = (items: string[]): string => {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
};

const pluralWord = (n: number, word: string): string =>
  `${n} ${n === 1 ? word : word.endsWith("s") ? `${word}es` : `${word}s`}`;

type PipelineVerdictInputs = {
  unexplained: number;
  parity: Row[];
  sanitization: Row[];
  loadersFailing: number;
  spoolExceptions: number;
  freshness: Row[];
  hostParity: Row[];
  hookOtelParity?: Row[];
  activeDisabledHarnesses?: number;
  unregisteredServices?: number;
  unavailable: string[];
};

function collectFreshnessIssues(
  freshness: Row[],
  critical: string[],
  warnings: string[],
): void {
  const missing = freshness.filter(
    (row) => row["lag_status"] === "missing",
  ).length;
  const criticalLag = freshness.filter(
    (row) => row["lag_status"] === "critical",
  ).length;
  const warningLag = freshness.filter(
    (row) => row["lag_status"] === "warning",
  ).length;
  if (missing > 0) critical.push(pluralWord(missing, "missing-fact source"));
  if (criticalLag > 0)
    critical.push(`${pluralWord(criticalLag, "source")} with fact lag > 6 h`);
  if (warningLag > 0)
    warnings.push(`${pluralWord(warningLag, "source")} with fact lag > 1 h`);
}

function collectParityAndHostIssues(
  parity: Row[],
  hostParity: Row[],
  critical: string[],
  warnings: string[],
): number {
  const parityMismatches = parity.filter((row) => Number(row["ok"]) !== 1);
  if (parityMismatches.length > 0) {
    const names = parityMismatches
      .map(
        (row) =>
          (HARNESS_LABEL as Record<string, string>)[String(row["harness"])] ??
          String(row["harness"]),
      )
      .join(", ");
    warnings.push(`${names} source parity`);
  }
  const perHarnessHost = hostParity.filter(
    (row) => String(row["harness"] ?? "") !== "",
  );
  const criticalHost = perHarnessHost.filter(
    (row) => row["parity_status"] === "critical",
  ).length;
  const warningHost = perHarnessHost.filter(
    (row) => row["parity_status"] === "warning",
  ).length;
  if (criticalHost > 0)
    critical.push(
      `${pluralWord(criticalHost, "harness")} with host parity < ${HOST_PARITY_WARN_PCT}%`,
    );
  if (warningHost > 0)
    warnings.push(
      `${pluralWord(warningHost, "harness")} with host parity < ${HOST_PARITY_GOOD_PCT}%`,
    );
  return parityMismatches.length;
}

const HOOK_OTEL_PARITY_CRITICAL_PCT = 50;
const HOOK_OTEL_PARITY_WARN_PCT = 80;
const HOOK_OTEL_MIN_OUTAGE_SESSIONS = 5;
const HOOK_OTEL_MIN_RATE_SESSIONS = 10;

const INAPPLICABLE_PARITY = new Set(["not_applicable", "empty"]);

function isHookOtelApplicable(row: Row): boolean {
  const applicability = String(row["parity_applicability"] ?? "");
  if (INAPPLICABLE_PARITY.has(applicability)) return false;
  if (applicability === "" && Number(row["eligible_sessions"] ?? 0) <= 0)
    return false;
  return Boolean(row["harness"]) && Number(row["otel_sessions"] ?? 0) > 0;
}

function classifyHookOtelRate(
  rawRate: unknown,
  otelSessions: number,
): { kind: "critical" | "warning" } | null {
  if (rawRate === null || rawRate === undefined || rawRate === "") return null;
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || otelSessions < HOOK_OTEL_MIN_RATE_SESSIONS)
    return null;
  if (rate < HOOK_OTEL_PARITY_CRITICAL_PCT) return { kind: "critical" };
  return rate < HOOK_OTEL_PARITY_WARN_PCT ? { kind: "warning" } : null;
}

function classifyHookOtelRow(
  row: Row,
): { kind: "outage"; label: string } | { kind: "critical" | "warning" } | null {
  if (!isHookOtelApplicable(row)) return null;
  const harness = String(row["harness"]);
  const otelSessions = Number(row["otel_sessions"]);
  const hookSessions = Number(row["hook_sessions"] ?? 0);
  if (hookSessions === 0 && otelSessions >= HOOK_OTEL_MIN_OUTAGE_SESSIONS) {
    return {
      kind: "outage",
      label: (HARNESS_LABEL as Record<string, string>)[harness] ?? harness,
    };
  }
  return classifyHookOtelRate(row["parity_rate"], otelSessions);
}

function collectHookOtelIssues(
  hookOtelParity: Row[],
  critical: string[],
  warnings: string[],
): void {
  const outages: string[] = [];
  let criticalDrop = 0;
  let warningDrop = 0;
  for (const row of hookOtelParity) {
    const verdict = classifyHookOtelRow(row);
    if (!verdict) continue;
    if (verdict.kind === "outage") outages.push(verdict.label);
    else if (verdict.kind === "critical") criticalDrop += 1;
    else warningDrop += 1;
  }
  if (outages.length > 0)
    critical.push(`${joinLabels(outages)} hook outage (0 hook sessions)`);
  if (criticalDrop > 0)
    critical.push(
      `${pluralWord(criticalDrop, "harness")} with hook-OTel parity < ${HOOK_OTEL_PARITY_CRITICAL_PCT}%`,
    );
  if (warningDrop > 0)
    warnings.push(
      `${pluralWord(warningDrop, "harness")} with hook-OTel parity < ${HOOK_OTEL_PARITY_WARN_PCT}%`,
    );
}

function collectSystemCriticalIssues(
  inputs: PipelineVerdictInputs,
  critical: string[],
): void {
  if (inputs.unexplained > 0) critical.push("unexplained coverage cells");
  const allSanitization = inputs.sanitization.find(
    (row) => row["source"] === "",
  );
  const sanitizationViolations = allSanitization
    ? Number(allSanitization["violations"])
    : 0;
  if (sanitizationViolations > 0)
    critical.push(pluralWord(sanitizationViolations, "sanitization violation"));
  if (inputs.loadersFailing > 0)
    critical.push(pluralWord(inputs.loadersFailing, "failing loader"));
  if (inputs.spoolExceptions > 0)
    critical.push(pluralWord(inputs.spoolExceptions, "hook spool exception"));
}

function collectOperationalWarnings(
  inputs: PipelineVerdictInputs,
  warnings: string[],
): void {
  const disabled = inputs.activeDisabledHarnesses ?? 0;
  if (disabled > 0)
    warnings.push(pluralWord(disabled, "active disabled harness"));
  const unreg = inputs.unregisteredServices ?? 0;
  if (unreg > 0) warnings.push(pluralWord(unreg, "unregistered service"));
}

export function buildPipelineVerdict(inputs: PipelineVerdictInputs): Row {
  const critical: string[] = [];
  const warnings: string[] = [];
  collectSystemCriticalIssues(inputs, critical);
  collectFreshnessIssues(inputs.freshness, critical, warnings);
  const parityMismatchCount = collectParityAndHostIssues(
    inputs.parity,
    inputs.hostParity,
    critical,
    warnings,
  );
  collectHookOtelIssues(inputs.hookOtelParity ?? [], critical, warnings);
  collectOperationalWarnings(inputs, warnings);
  const unavailable = inputs.unavailable.map((name) => `${name} check`);
  if (critical.length > 0) {
    const failedToRun =
      unavailable.length > 0
        ? ` The ${joinLabels(unavailable)} failed to run.`
        : "";
    return {
      tone: "worsening",
      mark: "✕",
      label: "Inspect",
      headline: `Inspect ${joinLabels([...critical, ...warnings])} before trusting affected metrics.${failedToRun}`,
      critical_count: critical.length,
      warning_count: warnings.length,
      unavailable_count: unavailable.length,
    };
  }
  if (unavailable.length > 0) {
    const alsoInspect =
      warnings.length > 0 ? ` Also inspect ${joinLabels(warnings)}.` : "";
    return {
      tone: "episodic",
      mark: "!",
      label: "Unavailable",
      headline: `Pipeline health is unknown: the ${joinLabels(unavailable)} failed to run.${alsoInspect}`,
      critical_count: 0,
      warning_count: warnings.length,
      unavailable_count: unavailable.length,
    };
  }
  if (warnings.length > 0) {
    return {
      tone: "episodic",
      mark: "!",
      label:
        parityMismatchCount > 0 && warnings.length === 1
          ? "Parity mismatch"
          : "Degraded",
      headline: `Inspect ${joinLabels(warnings)} before trusting affected metrics.`,
      critical_count: 0,
      warning_count: warnings.length,
      unavailable_count: 0,
    };
  }
  return {
    tone: "improving",
    mark: "✓",
    label: "Healthy",
    headline:
      "Pipeline loaders, hook spools, sanitization, coverage, source parity, freshness lag, and host parity checks are healthy.",
    critical_count: 0,
    warning_count: 0,
    unavailable_count: 0,
  };
}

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
  const recombRe = /:(all|harness)$/;
  const extra = errorKeys.some((key) => recombRe.test(key))
    ? ["recombination"]
    : [];
  for (const key of errorKeys) {
    if (!covered.has(key) && !recombRe.test(key)) extra.push(key);
  }
  return extra;
}

function unavailableChecks(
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

const decorateDailyRows = (rows: Row[]): Row[] =>
  rows.map((row) => {
    const raw = String(row["harness"] ?? "");
    const harnessKey = raw === "" ? UNRESOLVED_HARNESS_KEY : raw;
    const harnessLabel =
      raw === ""
        ? UNRESOLVED_HARNESS_LABEL
        : ((HARNESS_LABEL as Record<string, string>)[raw] ?? raw);
    return { ...row, harness_key: harnessKey, harness_label: harnessLabel };
  });

const loaderExceptions = (rows: Row[]): Row[] =>
  rows.filter((row) => Number(row["stale"]) === 1);

const freshnessExceptions = (rows: Row[]): Row[] =>
  rows.filter((row) => Number(row["facts_missing"]) === 1);

const selectedHarness = (params: Params) => {
  const harness = params["harness"] ?? "";
  return (rows: Row[]): Row[] =>
    harness === "" ? rows : rows.filter((row) => row["harness"] === harness);
};

const DAILY_ROWS = `SELECT toString(toDate(ts)) AS day, harness, count() AS n FROM (
    SELECT ts, harness, 'spans' AS source FROM introspection.spans FINAL WHERE ${inWindow("ts")}
    UNION ALL
    SELECT ts, harness, 'logs' FROM introspection.logs FINAL WHERE ${inWindow("ts")}
    UNION ALL
    SELECT ts, harness, 'hooks' FROM introspection.hook_rows
    WHERE ts >= ${START} AND ts < {end:DateTime64(3, 'UTC')}
        AND (${HARNESS_FILTER} OR (harness = '' AND {harness:String} = ''))
) GROUP BY day, harness ORDER BY day, harness`;

const JEV_DECISIONS = `WITH
    decisions AS (
        SELECT
            count() AS calls,
            toUInt64(sum(pl.attempts)) AS attempts,
            countIf(pl.attempts > 1) AS retries,
            if(count() > 0, 100 * countIf(pl.attempts > 1) / count(), NULL) AS retry_rate,
            countIf(pl.status = 'labelled') AS labelled,
            countIf(pl.status != 'labelled' OR pl.reason != '') AS failed,
            round(sum(pl.cost_usd), 6) AS cost_usd,
            countIf(pl.latency_ms > 0) AS timed,
            if(countIf(pl.latency_ms > 0) > 0, quantileExactIf(0.5)(pl.latency_ms, pl.latency_ms > 0), NULL) AS p50_latency_ms,
            if(countIf(pl.latency_ms > 0) > 0, quantileExactIf(0.95)(pl.latency_ms, pl.latency_ms > 0), NULL) AS p95_latency_ms,
            countIf(pl.classifier_version >= 2) AS v2_rows,
            countIf(pl.classifier_version < 2) AS v1_rows,
            uniqExactIf(pl.question_version, pl.question_version != '') AS question_versions
        FROM introspection.prompt_labels AS pl FINAL
        WHERE ${WINDOW} AND ${HARNESS_FILTER} AND pl.status != 'relabel_failed' AND position(pl.prompt_key, '#attempt:') = 0
    ),
    prompts AS (
        SELECT
            count() AS prompt_logs,
            uniqExactIf(
                tuple(
                    harness,
                    coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), attrs_string['gen_ai.conversation.id']),
                    coalesce(nullIf(attrs_string['prompt.id'], ''), nullIf(attrs_string['prompt_id'], ''), nullIf(attrs_string['x.prompt_hash'], ''), log_id)
                ),
                attrs_string['x.prompt_redacted'] != '1'
                    AND upper(attrs_string['prompt_status']) != 'REDACTED'
                    AND (
                        event_name != 'agy.user_prompt'
                        OR attrs_number['prompt_length'] > 0
                        OR attrs_string['x.prompt_hash'] != ''
                    )
            ) AS eligible_prompts
        FROM introspection.logs FINAL
        WHERE ${WINDOW} AND ${HARNESS_FILTER}
            AND event_name IN ('user_prompt', 'codex.user_prompt', 'omp.user_prompt', 'agy.user_prompt')
    ),
    tasks AS (
        SELECT
            count() AS root_tasks,
            countIf(labelled = 1) AS labelled_tasks
        FROM introspection.task_diagnostics_snapshot
        WHERE ${inWindow("start_ts")} AND is_subagent = 0
    )
SELECT
    d.calls AS calls,
    d.attempts AS attempts,
    d.retries AS retries,
    d.retry_rate AS retry_rate,
    d.labelled AS labelled,
    d.failed AS failed,
    d.cost_usd AS cost_usd,
    d.timed AS timed,
    d.p50_latency_ms AS p50_latency_ms,
    d.p95_latency_ms AS p95_latency_ms,
    d.v2_rows AS v2_rows,
    d.v1_rows AS v1_rows,
    d.question_versions AS question_versions,
    p.prompt_logs AS prompt_logs,
    greatest(p.eligible_prompts, d.labelled) AS eligible_prompts,
    d.labelled AS labelled_prompts,
    toUInt64(greatest(0, toInt64(greatest(p.eligible_prompts, d.labelled)) - toInt64(d.labelled))) AS unlabelled_prompts,
    if(greatest(p.eligible_prompts, d.labelled) > 0, round(least(100.0, 100.0 * toFloat64(d.labelled) / toFloat64(greatest(p.eligible_prompts, d.labelled))), 2), NULL) AS label_coverage_rate,
    if(greatest(p.eligible_prompts, d.labelled) > 0, round(least(100.0, 100.0 * toFloat64(d.labelled) / toFloat64(greatest(p.eligible_prompts, d.labelled))), 2), NULL) AS coverage_pct,
    t.root_tasks AS root_tasks,
    t.labelled_tasks AS labelled_tasks,
    if(t.root_tasks > 0, round(100.0 * toFloat64(t.labelled_tasks) / toFloat64(t.root_tasks), 2), NULL) AS task_label_coverage_rate
FROM decisions AS d
CROSS JOIN prompts AS p
CROSS JOIN tasks AS t`;

export const JEV_RUBRIC_VERSIONS = `SELECT
    if(pl.question_version != '', pl.question_version, concat('v', toString(pl.classifier_version))) AS question_version,
    if(pl.classifier_model != '', pl.classifier_model, 'unknown') AS judge_model,
    toString(min(pl.ts)) AS first_seen,
    toString(max(pl.ts)) AS last_seen,
    countIf(pl.status = 'labelled') AS prompts,
    count() AS decisions
FROM introspection.prompt_labels AS pl FINAL
WHERE ${WINDOW} AND ${HARNESS_FILTER} AND pl.status != 'relabel_failed' AND position(pl.prompt_key, '#attempt:') = 0
GROUP BY question_version, judge_model
ORDER BY last_seen DESC, question_version, judge_model`;

type JevJudgmentSpec = {
  judgment: string;
  primitive: "choice" | "noul" | "score";
  evalCond: string;
  trigCond: string;
  avgCol?: string;
  avgCond?: string;
  failScope: string;
};

const JEV_JUDGMENT_SPECS: readonly JevJudgmentSpec[] = [
  {
    judgment: "task_type",
    primitive: "choice",
    evalCond: "status = 'labelled'",
    trigCond: "task_type != ''",
    avgCol: "task_type_confidence",
    avgCond: "status = 'labelled' AND task_type != ''",
    failScope: "1",
  },
  {
    judgment: "sentiment",
    primitive: "score",
    evalCond: "status = 'labelled'",
    trigCond: "sentiment != ''",
    avgCol: "sentiment_confidence",
    avgCond: "status = 'labelled' AND sentiment != ''",
    failScope: "1",
  },
  {
    judgment: "correction",
    primitive: "noul",
    evalCond: "status = 'labelled'",
    trigCond: "correction >= 0.5",
    avgCol: "correction",
    avgCond: "status = 'labelled'",
    failScope: "1",
  },
  {
    judgment: "correction_kind",
    primitive: "choice",
    evalCond: "status = 'labelled' AND correction >= 0.5",
    trigCond: "correction_kind NOT IN ('', 'none')",
    failScope: "status != 'labelled' OR correction >= 0.5",
  },
  {
    judgment: "proactive_gap",
    primitive: "noul",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "proactive_gap >= 0.5",
    avgCol: "proactive_gap",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "handoff_any_fits",
    primitive: "noul",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "handoff_any_fits >= 0.5",
    avgCol: "handoff_any_fits",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "handoff_intent",
    primitive: "choice",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "handoff_intent != ''",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "prompt_specificity",
    primitive: "score",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "prompt_specificity > 0",
    avgCol: "prompt_specificity_score",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "complexity",
    primitive: "score",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "complexity > 0",
    avgCol: "complexity_score",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "rework_severity",
    primitive: "score",
    evalCond:
      "status = 'labelled' AND classifier_version >= 2 AND correction >= 0.5",
    trigCond: "rework_severity > 0",
    avgCol: "rework_severity_score",
    avgCond:
      "status = 'labelled' AND classifier_version >= 2 AND correction >= 0.5",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "friction_target",
    primitive: "choice",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "friction_target NOT IN ('', 'none')",
    avgCol: "friction_target_confidence",
    avgCond:
      "status = 'labelled' AND classifier_version >= 2 AND friction_target != ''",
    failScope: "classifier_version >= 2",
  },
];

const jevJudgmentMetrics = (spec: JevJudgmentSpec): string => {
  const k = spec.judgment;
  const avgExpr =
    spec.avgCol && spec.avgCond
      ? `if(countIf(${spec.avgCond}) > 0, toNullable(round(avgIf(${spec.avgCol}, ${spec.avgCond}), 4)), CAST(NULL, 'Nullable(Float64)'))`
      : `CAST(NULL, 'Nullable(Float64)')`;
  return `    toUInt64(countIf(${spec.evalCond})) AS ${k}_cases,
    toUInt64(sumIf(attempts, ${spec.evalCond})) AS ${k}_attempts,
    toUInt64(countIf(${spec.evalCond} AND (${spec.trigCond}))) AS ${k}_triggered,
    ${avgExpr} AS ${k}_avg,
    toUInt64(countIf(${spec.evalCond} AND classifier_version >= 2)) AS ${k}_v2,
    toUInt64(countIf((status != 'labelled' OR reason != '') AND (${spec.failScope}))) AS ${k}_failed`;
};

const jevJudgmentProjection = (spec: JevJudgmentSpec): string => {
  const k = spec.judgment;
  return `SELECT
    '${k}' AS judgment,
    '${spec.primitive}' AS primitive,
    ${k}_cases AS cases,
    ${k}_attempts AS attempts,
    ${k}_triggered AS triggered_or_populated,
    if(${k}_cases > 0, 100 * ${k}_triggered / ${k}_cases, NULL) AS trigger_rate,
    ${k}_avg AS avg_confidence_or_score,
    ${k}_v2 AS v2_cases,
    ${k}_failed AS failed_cases
FROM stats`;
};

export const JEV_JUDGMENTS = `WITH stats AS (
SELECT
${JEV_JUDGMENT_SPECS.map(jevJudgmentMetrics).join(",\n")}
FROM introspection.prompt_labels FINAL
WHERE ${WINDOW} AND ${HARNESS_FILTER} AND status != 'relabel_failed' AND position(prompt_key, '#attempt:') = 0
)
SELECT * FROM (
${JEV_JUDGMENT_SPECS.map(jevJudgmentProjection).join("\nUNION ALL\n")}
)
ORDER BY indexOf([${JEV_JUDGMENT_SPECS.map((s) => `'${s.judgment}'`).join(", ")}], judgment)`;

const JEV_FAILURES = `SELECT
    if(pl.reason != '', pl.reason, pl.status) AS reason,
    pl.status AS status,
    count() AS failures,
    toUInt64(sum(pl.attempts)) AS attempts,
    toString(max(pl.classified_at)) AS last_seen
FROM introspection.prompt_labels AS pl FINAL
WHERE pl.ts >= ${START} AND pl.ts < {end:DateTime64(3, 'UTC')} AND ${HARNESS_FILTER} AND (pl.status != 'labelled' OR pl.reason != '')
GROUP BY reason, status
ORDER BY failures DESC, reason, status`;

const SIDECAR_JUDGES = `SELECT
    judge_kind,
    count() AS calls,
    toUInt64(sum(non_noop_fired)) AS fired,
    if(calls > 0, 100 * fired / calls, NULL) AS fire_rate,
    round(sum(duration_seconds), 2) AS total_seconds,
    round(sum(cost_usd), 4) AS cost_usd
FROM introspection.sidecar_judges
WHERE ${WINDOW} AND ${SELECTED}
GROUP BY judge_kind
ORDER BY calls DESC, judge_kind`;

const PROBE_RUNS = `SELECT
    p.harness AS harness,
    if(p.model != '', p.model, p.response_model) AS model,
    count() AS runs,
    toUInt64(countIf(NOT ${probeExecError("p")})) AS completed_runs,
    toUInt64(countIf(${probeExecError("p")})) AS exec_errors,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 1)) AS passed,
    if(completed_runs > 0, 100 * passed / completed_runs, NULL) AS pass_rate,
    if(completed_runs > 0, round(avgIf(p.score, NOT ${probeExecError("p")}), 4), NULL) AS avg_score,
    toString(max(p.ts)) AS last_run_at
FROM introspection.probe_runs AS p FINAL
WHERE ${inWindow("p.ts")} AND ({harness:String} = '' OR p.harness = {harness:String})
GROUP BY p.harness, model
ORDER BY last_run_at DESC, harness, model`;

const HOST_PARITY = `SELECT
    harness,
    count() AS calls,
    countIf(host_name != '') AS with_host,
    if(calls > 0, 100 * with_host / calls, NULL) AS fill_rate,
    uniqExactIf(host_name, host_name != '') AS distinct_hosts
FROM (
    SELECT harness, toString(host_name) AS host_name
    FROM introspection.tool_calls_snapshot
    WHERE ${inWindow("ts")}
    UNION ALL
    SELECT harness, toString(host_name) AS host_name
    FROM introspection.usage_events_snapshot
    WHERE ${inWindow("ts")}
)
GROUP BY ROLLUP(harness)
ORDER BY harness`;

export const hookEligibleHarnesses = (registry: Registry): Harness[] => {
  const eligible = new Set<Harness>();
  for (const route of registry.routes)
    if (route.source === "hooks") eligible.add(route.harness);
  return [...eligible].toSorted();
};

export function hookOtelParityQuery(registry: Registry): string {
  const eligible = hookEligibleHarnesses(registry);
  const eligibleSql =
    eligible.length > 0 ? eligible.map((h) => `'${h}'`).join(", ") : "''";
  return `WITH
    otel AS (
        SELECT DISTINCT harness, session_id
        FROM (
            SELECT harness, session_id
            FROM introspection.task_diagnostics_snapshot
            WHERE ${inWindow("start_ts")} AND session_id != ''
            UNION ALL
            SELECT
                harness,
                coalesce(
                    nullIf(attrs_string['gen_ai.conversation.id'], ''),
                    nullIf(attrs_string['session.id'], ''),
                    nullIf(attrs_string['conversation.id'], ''),
                    attrs_string['thread.id']
                ) AS session_id
            FROM introspection.spans
            WHERE ${inWindow("ts")}
                AND (
                    attrs_string['gen_ai.conversation.id'] != ''
                    OR attrs_string['session.id'] != ''
                    OR attrs_string['conversation.id'] != ''
                    OR attrs_string['thread.id'] != ''
                )
        )
        WHERE session_id != ''
    ),
    hooks AS (
        SELECT harness, session_id, count() AS hook_events
        FROM introspection.hook_rows
        WHERE ${inWindow("ts")} AND session_id != ''
        GROUP BY harness, session_id
    ),
    combined AS (
        SELECT
            if(o.harness != '', o.harness, h.harness) AS harness,
            toUInt8(o.session_id != '') AS has_otel,
            toUInt8(h.session_id != '') AS has_hook,
            ifNull(h.hook_events, 0) AS hook_events,
            toUInt8(if(o.harness != '', o.harness, h.harness) IN (${eligibleSql})) AS hook_eligible
        FROM otel AS o
        FULL OUTER JOIN hooks AS h
            ON o.harness = h.harness AND o.session_id = h.session_id
    )
SELECT
    harness,
    countIf(has_hook = 1) AS hook_sessions,
    countIf(has_otel = 1) AS otel_sessions,
    countIf(has_hook = 1 AND has_otel = 1) AS matched_sessions,
    countIf(has_hook = 1 AND has_otel = 0) AS hook_only_sessions,
    countIf(has_otel = 1 AND has_hook = 0) AS otel_only_sessions,
    toUInt64(sumIf(hook_events, has_hook = 1 AND has_otel = 0)) AS hook_only_events,
    countIf(hook_eligible = 1) AS eligible_sessions,
    if(
        countIf(hook_eligible = 1) > 0,
        100 * countIf(hook_eligible = 1 AND has_hook = 1 AND has_otel = 1) / countIf(hook_eligible = 1),
        NULL
    ) AS parity_rate,
    if(
        harness != '' AND countIf(hook_eligible = 1) = 0,
        'not_applicable',
        if(countIf(hook_eligible = 1) = 0, 'empty', 'applicable')
    ) AS parity_applicability
FROM combined
GROUP BY ROLLUP(harness)
ORDER BY harness`;
}

const USAGE_TO_TASK_PARITY = `WITH
    usage AS (
        SELECT harness,
            count() AS usage_calls,
            uniqExact(session_id) AS usage_sessions,
            toUInt64(sum(greatest(0.0, input_tokens) + greatest(0.0, output_tokens))) AS usage_tokens
        FROM introspection.usage_events_snapshot
        WHERE ${inWindow("ts")}
        GROUP BY harness
    ),
    tasks AS (
        SELECT harness,
            count() AS tasks,
            uniqExact(session_id) AS task_sessions,
            toUInt64(sum(greatest(0.0, toFloat64(input_tokens)) + greatest(0.0, toFloat64(output_tokens)))) AS task_tokens
        FROM introspection.task_diagnostics_snapshot FINAL
        WHERE ${inWindow("start_ts")}
        GROUP BY harness
    )
SELECT
    if(u.harness != '', u.harness, t.harness) AS harness,
    ifNull(u.usage_calls, 0) AS usage_calls,
    ifNull(u.usage_sessions, 0) AS usage_sessions,
    ifNull(u.usage_tokens, 0) AS usage_tokens,
    ifNull(t.tasks, 0) AS tasks,
    ifNull(t.task_sessions, 0) AS task_sessions,
    ifNull(t.task_tokens, 0) AS task_tokens,
    greatest(0, toInt64(ifNull(u.usage_tokens, 0)) - toInt64(ifNull(t.task_tokens, 0))) AS unlinked_tokens,
    if(ifNull(u.usage_tokens, 0) > 0,
        round(100.0 * greatest(0, toInt64(ifNull(u.usage_tokens, 0)) - toInt64(ifNull(t.task_tokens, 0))) / toFloat64(ifNull(u.usage_tokens, 0)), 2),
        NULL
    ) AS unlinked_pct
FROM usage AS u
FULL OUTER JOIN tasks AS t ON t.harness = u.harness
WHERE usage_tokens > 0 OR task_tokens > 0
ORDER BY unlinked_tokens DESC, harness`;

const OUTPUT_LENGTH_PARITY = `SELECT
    harness,
    count() AS calls,
    countIf(output_length IS NOT NULL) AS populated_calls,
    countIf(output_length IS NULL) AS null_calls,
    if(calls > 0, 100 * null_calls / calls, NULL) AS null_rate,
    countIf(output_length IS NOT NULL AND output_length >= 2086) AS truncated_calls,
    if(populated_calls > 0, 100 * truncated_calls / populated_calls, NULL) AS truncation_rate
FROM introspection.tool_calls_snapshot
WHERE ${inWindow("ts")}
GROUP BY ROLLUP(harness)
ORDER BY harness`;

const UNREGISTERED_SERVICES = `SELECT
    service_name,
    spans,
    logs,
    last_seen
FROM introspection.pipeline_raw_unregistered_services
ORDER BY (spans + logs) DESC, service_name ASC
LIMIT 20`;

export const sanitizationRows = (
  query: Query,
  params?: Params,
): Promise<Row[]> =>
  params?.["start"] && params?.["end"]
    ? query(SANITIZATION_WINDOWED, {
        start: params["start"],
        end: params["end"],
        harness: params["harness"] ?? "",
      })
    : query(SANITIZATION, { harness: params?.["harness"] ?? "" });

export type Unrouted = { list: Row[]; totals: Row[] };

export const unroutedRows = async (
  query: Query,
  registry: Registry,
  params: Params,
): Promise<Unrouted> => {
  const list = await query(unroutedQuery(registry), params);
  const totals = await query(unroutedTotalsQuery(registry), params);
  return { list, totals };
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
