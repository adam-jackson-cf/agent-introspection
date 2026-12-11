import type { Row } from "../src/contracts";

export const HOME_PATH =
  "'/(Users|home)/[A-Za-z0-9._-]+|/root([/[:space:];:,\"]|$)'";
export const HOME_PATH_CUTOFF = "2026-10-13 00:00:00";
export const AFTER_CUTOFF = `loaded_at >= toDateTime64('${HOME_PATH_CUTOFF}', 3, 'UTC')`;

const RAW_FAMILIES = {
  hooks: ["agent_introspection.hook_event", "agent-introspection.hook-event/1"],
  spool: [
    "agent_introspection.spool_status",
    "agent-introspection.spool-status/1",
  ],
} as const;

export const rawFamily = (family: keyof typeof RAW_FAMILIES): string => {
  const [event, schema] = RAW_FAMILIES[family];
  return `resources_string['service.name'] = 'agent-introspection' AND attributes_string['event.name'] = '${event}' AND JSONExtractString(body, 'schema') = '${schema}'`;
};
export const RAW_ANY_FAMILY = `(${(
  Object.keys(RAW_FAMILIES) as (keyof typeof RAW_FAMILIES)[]
)
  .map((family) => `(${rawFamily(family)})`)
  .join(" OR ")})`;
export const NS_AGO = (interval: string) =>
  `toUInt64(toUnixTimestamp(now() - INTERVAL ${interval})) * 1000000000`;

export const spoolExceptions = (rows: Row[]): Row[] =>
  rows.filter(
    (row) =>
      row["state"] === "unknown" ||
      Number(row["delivery_gap"]) === 1 ||
      Number(row["rejected"]) > 0 ||
      String(row["last_error_class"] ?? "") !== "",
  );

export const spoolSummary = (rows: Row[]): Row => {
  const unknown = rows.filter((row) => row["state"] === "unknown").length;
  return { reporting: rows.length - unknown, unknown };
};

const SPOOL_STALE_SECONDS = 300;

export const SPOOL_STATUS = `SELECT host, toString(reported) AS reported_at, age_seconds,
    if(age_seconds > ${SPOOL_STALE_SECONDS}, 'unknown', 'reporting') AS state,
    if(state = 'unknown', NULL, JSONExtract(latest, 'pending', 'Nullable(Int64)')) AS pending,
    if(state = 'unknown', NULL, JSONExtract(latest, 'rejected', 'Nullable(Int64)')) AS rejected,
    if(state = 'unknown', NULL, JSONExtract(latest, 'oldest_pending_seconds', 'Nullable(Int64)')) AS oldest_pending_seconds,
    JSONExtractString(latest, 'last_error_class') AS last_error_class,
    JSONExtractString(latest, 'cli_version') AS cli_version
FROM (
    -- \`latest\`, not \`body\`: the alias would shadow the column the family filter reads.
    SELECT resources_string['host.name'] AS host, argMax(body, observed_timestamp) AS latest,
        fromUnixTimestamp64Nano(toInt64(max(observed_timestamp)), 'UTC') AS reported,
        dateDiff('second', reported, now()) AS age_seconds
    FROM signoz_logs.distributed_logs_v2
    WHERE timestamp > ${NS_AGO("31 DAY")} AND observed_timestamp > ${NS_AGO("30 DAY")}
        AND ${rawFamily("spool")}
    GROUP BY host
)
ORDER BY host`;

const DELIVERY_LAG_MINUTES = 5;
const DELIVERY_WINDOW = "24 HOUR";

export const ORDERED_TOTALS =
  "arrayMap(beat -> beat.2, arraySort(groupArray((produced_ns, sent_total))))";

export const SENT_FROM_TOTALS = (totals: string): string =>
  `arraySum(arrayMap((cur, prev) -> if(cur >= prev, cur - prev, cur), arrayPopFront(${totals}), arrayPopBack(${totals})))`;

export const PRODUCER_PRUNE = "4 DAY";

export const LOGS_TABLE = "signoz_logs.distributed_logs_v2";
export const HOOK_EVENTS_TABLE = "introspection.hook_events";

export const deliveryBeats = (source: string): string => `beats AS (
    SELECT host, family,
        ${ORDERED_TOTALS} AS totals,
        min(observed_ns) AS first_ns, max(observed_ns) AS last_ns
    FROM (
        SELECT resources_string['host.name'] AS host, observed_timestamp AS observed_ns,
            timestamp AS produced_ns, family,
            JSONExtractInt(body, 'sent_total', family) AS sent_total
        FROM ${source}
        ARRAY JOIN ['hook-event'] AS family
        WHERE timestamp > ${NS_AGO(PRODUCER_PRUNE)}
            AND observed_timestamp > ${NS_AGO(DELIVERY_WINDOW)} AND observed_timestamp <= ${NS_AGO(`${DELIVERY_LAG_MINUTES} MINUTE`)}
            AND ${rawFamily("spool")}
    )
    GROUP BY host, family
)`;

export const deliveryArrived = (source: string): string => `arrived AS (
    SELECT resources_string['host.name'] AS host,
        'hook-event' AS family,
        observed_timestamp AS observed_ns
    FROM ${source}
    WHERE observed_timestamp > ${NS_AGO("25 HOUR")}
        AND ${rawFamily("hooks")}
)`;

export const spoolDelivery = (
  source: string,
): string => `WITH ${deliveryBeats(source)},
${deliveryArrived(source)}
SELECT b.host AS host, b.family AS family,
    ${SENT_FROM_TOTALS("b.totals")} AS sent,
    countIf(a.observed_ns > b.first_ns AND a.observed_ns <= b.last_ns) AS received
FROM beats AS b
LEFT JOIN arrived AS a ON a.host = b.host AND a.family = b.family
GROUP BY b.host, b.family, b.totals, b.first_ns, b.last_ns
ORDER BY host, family`;

export const SPOOL_DELIVERY = spoolDelivery(LOGS_TABLE);

export const spoolFactsDelivery = (
  source: string,
  factsTable = HOOK_EVENTS_TABLE,
): string => `WITH ${deliveryBeats(source)},
arrived_ids AS (
    SELECT resources_string['host.name'] AS host,
        'hook-event' AS family,
        observed_timestamp AS observed_ns,
        JSONExtractString(body, 'event_id') AS event_id
    FROM ${source}
    WHERE observed_timestamp > ${NS_AGO("25 HOUR")}
        AND ${rawFamily("hooks")}
),
loaded_ids AS (
    SELECT DISTINCT event_id
    FROM ${factsTable} FINAL
    WHERE event_id != '' AND event_id IN (SELECT event_id FROM arrived_ids WHERE event_id != '')
)
SELECT b.host AS host, b.family AS family,
    countIf(a.observed_ns > b.first_ns AND a.observed_ns <= b.last_ns AND a.event_id != '' AND l.event_id != '') AS facts_loaded
FROM beats AS b
LEFT JOIN arrived_ids AS a ON a.host = b.host AND a.family = b.family
LEFT JOIN loaded_ids AS l ON l.event_id = a.event_id
GROUP BY b.host, b.family, b.first_ns, b.last_ns
ORDER BY host, family`;

export const SPOOL_FACTS_DELIVERY = spoolFactsDelivery(
  LOGS_TABLE,
  HOOK_EVENTS_TABLE,
);

export const PIPELINE_RAW_SPOOL = `SELECT host, reported_at, age_seconds, state,
    pending, rejected, oldest_pending_seconds,
    last_error_class, cli_version,
    hooks_sent, hooks_received, hooks_loaded
FROM introspection.pipeline_raw_spool
ORDER BY host`;

const GAP_FLOOR = 2;
const GAP_FRACTION = 0.02;

const DELIVERY_COLUMNS = {
  "hook-event": ["hooks_sent", "hooks_received", "hooks_loaded"],
} as const;

const hasCountGap = (expected: number | null, actual: number | null): boolean =>
  expected !== null &&
  actual !== null &&
  expected - actual > Math.max(GAP_FLOOR, Math.ceil(expected * GAP_FRACTION));

const gapStage = (signozGap: boolean, factsGap: boolean): string => {
  if (signozGap && factsGap) return "signoz_and_facts";
  if (signozGap) return "signoz";
  if (factsGap) return "facts_store";
  return "";
};

const toNullableCount = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const withDelivery = (
  status: Row[],
  delivery: Row[],
  factsDelivery: Row[] = [],
): Row[] => status.map((row) => hostDelivery(row, delivery, factsDelivery));

const hostDelivery = (row: Row, delivery: Row[], factsDelivery: Row[]): Row => {
  const merged: Row = { ...row, delivery_gap: 0, delivery_gap_stage: "" };
  const mine = delivery.filter((entry) => entry["host"] === row["host"]);
  const myFacts = factsDelivery.filter(
    (entry) => entry["host"] === row["host"],
  );
  let signozGap = false;
  let factsGap = false;
  for (const [family, [sentKey, receivedKey, loadedKey]] of Object.entries(
    DELIVERY_COLUMNS,
  )) {
    const entry = mine.find((item) => item["family"] === family);
    const factsEntry = myFacts.find((item) => item["family"] === family);
    const sent = entry
      ? toNullableCount(entry["sent"])
      : toNullableCount(row[sentKey]);
    const received = entry
      ? toNullableCount(entry["received"])
      : toNullableCount(row[receivedKey]);
    const loaded = factsEntry
      ? toNullableCount(factsEntry["facts_loaded"])
      : entry
        ? toNullableCount(entry["facts_loaded"])
        : toNullableCount(row[loadedKey]);
    merged[sentKey] = sent;
    merged[receivedKey] = received;
    merged[loadedKey] = loaded;
    if (hasCountGap(sent, received)) signozGap = true;
    if (hasCountGap(received, loaded)) factsGap = true;
  }
  if (signozGap || factsGap) merged["delivery_gap"] = 1;
  merged["delivery_gap_stage"] = gapStage(signozGap, factsGap);
  return merged;
};
