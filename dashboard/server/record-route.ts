import type { Row } from "../src/contracts";

export const HOME_PATH =
  "'/(Users|home)/[A-Za-z0-9._-]+|/root([/[:space:];:,\"]|$)'";
export const HOME_PATH_CUTOFF = "2026-10-13 00:00:00";
export const AFTER_CUTOFF = `loaded_at >= toDateTime64('${HOME_PATH_CUTOFF}', 3, 'UTC')`;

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

export const toNullableCount = (value: unknown): number | null => {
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
