import type { Row } from "../src/contracts";
import {
  parseSessionBoundsRow,
  type SessionBounds,
} from "../../packages/diagnosis/session-horizon";
import { batch, batchSettled, live, type Query } from "./clickhouse";
import {
  buildSessionPageBound,
  parseSessionIdentity,
  parseSessionPageParams,
  type SessionPageKind,
  type SessionPageParams,
} from "./session-params";
import {
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  type ViewQueries,
} from "./views";

export {
  parseSessionIdentity,
  parseSessionPageParams,
  type SessionPageKind,
  type SessionPageParams,
};

export type SessionQueryLanes = {
  view: Query;
  control: Query;
};

const SESSION_LIVE_CONCURRENCY = 2;

const LIVE_SESSION_WHERE =
  /(FROM introspection\.(?:usage_events|tool_calls|model_calls|user_signals|safety_events)\s+WHERE\s+)(harness = \{harness:String\})/g;

const emptyDataFor = (queries: ViewQueries): Record<string, Row[]> =>
  Object.fromEntries(Object.keys(queries).map((name) => [name, []]));

const emptySessionPage = (): Record<string, Row[]> => ({
  rows: [],
  total: [{ total: 0 }],
});

const hasSessionSnapshotRows = (data: Record<string, Row[]>): boolean =>
  ["tasks", "usage", "calls", "signals", "safety"].some(
    (key) => (data[key]?.length ?? 0) > 0,
  );

export const pageTotal = (result: Record<string, Row[]>): number =>
  Number(result["total"]?.[0]?.["total"] ?? 0);

const isUnfilteredSessionPage = (page: SessionPageParams): boolean =>
  page.idParam === "" &&
  page.afterTs === "" &&
  page.beforeTs === "" &&
  page.outcome === "" &&
  page.signalType === "" &&
  page.eventFamily === "" &&
  page.exposureTier === "";

async function sessionPredatesSnapshot(
  query: Query,
  harness: string,
  session: string,
): Promise<boolean> {
  const rows = await query(SESSION_PREDATES_SNAPSHOT_QUERY, {
    harness,
    session,
  });
  return Number(rows[0]?.["predates"] ?? 0) === 1;
}

function boundLiveSessionQueries(
  queries: ViewQueries,
  bounds: SessionBounds | null,
): { queries: ViewQueries; extraParams: Record<string, string> } {
  const liveQueries = live(queries);
  if (!bounds || !bounds.found)
    return { queries: liveQueries, extraParams: {} };
  const tsClause =
    "ts >= {ts_start:DateTime64(9, 'UTC')} AND ts <= {ts_end:DateTime64(9, 'UTC')} AND ";
  return {
    queries: Object.fromEntries(
      Object.entries(liveQueries).map(([name, sql]) => [
        name,
        sql.replace(LIVE_SESSION_WHERE, `$1${tsClause}$2`),
      ]),
    ),
    extraParams: { ts_start: bounds.minTs, ts_end: bounds.maxTs },
  };
}

async function runLiveSessionQueries(
  sessionLanes: SessionQueryLanes,
  queries: ViewQueries,
  bound: Record<string, string>,
  identity: { harness: string; session: string },
  emptyFallback: () => Record<string, Row[]>,
): Promise<Record<string, Row[]>> {
  const boundsRows = await sessionLanes.control(SESSION_BOUNDS_QUERY, {
    harness: identity.harness,
    session: identity.session,
  });
  const bounds = parseSessionBoundsRow(boundsRows[0]);
  if (bounds && !bounds.found) return emptyFallback();
  const nonSafety: ViewQueries = {};
  const safetyOnly: ViewQueries = {};
  for (const [name, sql] of Object.entries(queries)) {
    if (name === "safety" || name === "safety_summary") safetyOnly[name] = sql;
    else nonSafety[name] = sql;
  }
  const { queries: boundedNonSafety, extraParams } = boundLiveSessionQueries(
    nonSafety,
    bounds,
  );
  const mergedQueries: ViewQueries = { ...boundedNonSafety, ...safetyOnly };
  const settled = await batchSettled(
    sessionLanes.view,
    mergedQueries,
    { ...bound, ...extraParams },
    undefined,
    SESSION_LIVE_CONCURRENCY,
  );
  return { ...emptyDataFor(queries), ...settled.data };
}

export async function resolveSessionData(
  sessionLanes: SessionQueryLanes,
  harness: string,
  session: string,
): Promise<{
  data: Record<string, Row[]>;
  source: "snapshot" | "live";
  predatesSnapshot: boolean;
}> {
  const identity = { harness, session };
  const bound = { harness, session };
  if (await sessionPredatesSnapshot(sessionLanes.control, harness, session)) {
    return {
      data: await runLiveSessionQueries(
        sessionLanes,
        SESSION_QUERIES,
        bound,
        identity,
        () => emptyDataFor(SESSION_QUERIES),
      ),
      source: "live",
      predatesSnapshot: true,
    };
  }
  const snap = await batch(sessionLanes.view, SESSION_QUERIES, bound);
  if (hasSessionSnapshotRows(snap))
    return { data: snap, source: "snapshot", predatesSnapshot: false };
  return {
    data: await runLiveSessionQueries(
      sessionLanes,
      SESSION_QUERIES,
      bound,
      identity,
      () => emptyDataFor(SESSION_QUERIES),
    ),
    source: "live",
    predatesSnapshot: false,
  };
}

export async function resolveSessionPageData(
  sessionLanes: SessionQueryLanes,
  kind: SessionPageKind,
  identity: { harness: string; session: string },
  page: SessionPageParams,
): Promise<Record<string, Row[]>> {
  const queries =
    kind === "calls"
      ? SESSION_CALLS_PAGE_QUERIES
      : kind === "safety"
        ? SESSION_SAFETY_PAGE_QUERIES
        : SESSION_SIGNALS_PAGE_QUERIES;
  const bound = buildSessionPageBound(
    kind,
    identity.harness,
    identity.session,
    page,
  );
  if (
    await sessionPredatesSnapshot(
      sessionLanes.control,
      identity.harness,
      identity.session,
    )
  ) {
    if (kind === "safety") {
      const settled = await batchSettled(sessionLanes.view, queries, bound);
      return { ...emptySessionPage(), ...settled.data };
    }
    return runLiveSessionQueries(
      sessionLanes,
      queries,
      bound,
      identity,
      emptySessionPage,
    );
  }
  const snap = await batch(sessionLanes.view, queries, bound);
  if (kind === "safety") return snap;
  const inSnapshot =
    pageTotal(snap) > 0 ||
    (!isUnfilteredSessionPage(page) &&
      pageTotal(
        await batch(
          sessionLanes.view,
          { total: queries.total },
          buildSessionPageBound(kind, identity.harness, identity.session, {
            ...page,
            afterTs: "",
            beforeTs: "",
            idParam: "",
            outcome: "",
            signalType: "",
            eventFamily: "",
            exposureTier: "",
          }),
        ),
      ) > 0);
  return inSnapshot
    ? snap
    : runLiveSessionQueries(
        sessionLanes,
        queries,
        bound,
        identity,
        emptySessionPage,
      );
}
