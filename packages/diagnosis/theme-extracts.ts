/**
 * Pure in-memory extract JSON normalizers for Stage 2 theme packets.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_extracts.py`.
 */

import { asOptFloat } from "./sql";
import {
  ae18BaselineForThemes,
  astSnapshotsFromExtract,
  regimeMarkersFromExtract,
} from "./theme-extracts-code";
import { faultLinkagesFromExtract } from "./theme-extracts-faults";
import { jevCandidatesFromExtract } from "./theme-extracts-jev";
import {
  BLOCKED_DECISIONS,
  CANCELLED_DECISIONS,
  type ExtractRecord,
  type MutableExtractRecord,
  NOOP_DECISIONS,
  type ObservationDateInput,
  isAfterObservationDate,
  isRecord,
  isSequence,
  itemTs,
  getStringField,
  getTruthyString,
} from "./theme-extracts-shared";

export * from "./theme-extracts-code";
export * from "./theme-extracts-faults";
export * from "./theme-extracts-jev";
export * from "./theme-extracts-shared";

export type BucketExtractFields = [
  MutableExtractRecord,
  MutableExtractRecord[],
  MutableExtractRecord[],
  MutableExtractRecord[],
  string | null,
  Record<string, MutableExtractRecord[]>,
  boolean,
  MutableExtractRecord[],
];

export function eventMatchesBucket(
  ev: ExtractRecord,
  targetBucket: string,
  extractBucket: string,
): boolean {
  const evBucket = getTruthyString(ev, "project_bucket", "").trim();
  return evBucket ? evBucket === targetBucket : targetBucket === extractBucket;
}

export function extractBridgeBuckets(
  extractData: ExtractRecord | null | undefined,
): Set<string> {
  if (!isRecord(extractData)) return new Set();
  const block = extractData["bridges"];
  if (!isRecord(block)) return new Set();
  const out = new Set<string>();
  for (const key of ["agent_rails", "jev_guard"]) {
    const bridge = block[key];
    if (!isRecord(bridge)) continue;
    const events = bridge["events"];
    if (!isSequence(events)) continue;
    for (const ev of events) {
      if (!isRecord(ev)) continue;
      const evBucket = getTruthyString(ev, "project_bucket", "").trim();
      if (evBucket) out.add(evBucket);
    }
  }
  return out;
}

function normalizeBridgeEvent(
  ev: ExtractRecord,
  bridgeName: string,
  isRails: boolean,
): MutableExtractRecord {
  const dec = getStringField(ev, "decision", "").toLowerCase();
  const src = isRails
    ? getTruthyString(ev, "rule_id", "") ||
      getTruthyString(ev, "hook_event", "") ||
      "unknown"
    : getTruthyString(ev, "policy", "") || "unknown";
  return {
    source: `${bridgeName}:${src}`,
    blocked: BLOCKED_DECISIONS.has(dec),
    triggered: !NOOP_DECISIONS.has(dec),
    cancelled: isRails ? CANCELLED_DECISIONS.has(dec) : false,
    latency_ms: asOptFloat(ev["latency_ms"]),
  };
}

interface BridgeScope {
  readonly bridgeName: string;
  readonly isRails: boolean;
  readonly targetBucket: string;
  readonly extractBucket: string;
  readonly observationDate: ObservationDateInput;
}

function collectSingleBridgeEvents(
  bridge: unknown,
  scope: BridgeScope,
): MutableExtractRecord[] {
  if (!isRecord(bridge)) return [];
  const rawEvents = bridge["events"];
  if (!isSequence(rawEvents)) return [];
  const out: MutableExtractRecord[] = [];
  for (const ev of rawEvents) {
    if (
      !isRecord(ev) ||
      !eventMatchesBucket(ev, scope.targetBucket, scope.extractBucket) ||
      isAfterObservationDate(itemTs(ev), scope.observationDate)
    ) {
      continue;
    }
    out.push(normalizeBridgeEvent(ev, scope.bridgeName, scope.isRails));
  }
  return out;
}

export function hookEventsFromExtract(
  extractData: ExtractRecord,
  targetBucket: string,
  extractBucket: string,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const block = extractData["bridges"];
  if (!isRecord(block)) return [];
  return [
    ...collectSingleBridgeEvents(block["agent_rails"], {
      bridgeName: "agent_rails",
      isRails: true,
      targetBucket,
      extractBucket,
      observationDate,
    }),
    ...collectSingleBridgeEvents(block["jev_guard"], {
      bridgeName: "jev_guard",
      isRails: false,
      targetBucket,
      extractBucket,
      observationDate,
    }),
  ];
}

export function faultTelemetryAvailable(extractData: ExtractRecord): boolean {
  if (extractData["clickhouse_enriched"] === false) return false;
  const block = extractData["fault_linkage"];
  if (isRecord(block)) {
    const summary = block["summary"];
    if (isRecord(summary) && summary["fault_evidence"] === "git_only") {
      return false;
    }
    if (
      Object.hasOwn(block, "telemetry_coverage_start") ||
      Object.hasOwn(block, "telemetry_coverage_end")
    ) {
      return (
        Boolean(block["telemetry_coverage_start"]) &&
        Boolean(block["telemetry_coverage_end"])
      );
    }
  }
  return true;
}

export function collectHookEvents(
  allExtracts: readonly (readonly [string, ExtractRecord])[],
  bucketName: string,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const out: MutableExtractRecord[] = [];
  for (const [extractBucket, payload] of allExtracts) {
    out.push(
      ...hookEventsFromExtract(
        payload,
        bucketName,
        extractBucket,
        observationDate,
      ),
    );
  }
  return out;
}

export function extractFieldsForBucket(
  extractForBucket: ExtractRecord | null | undefined,
  observationDate: ObservationDateInput = null,
): BucketExtractFields {
  if (!isRecord(extractForBucket)) {
    return [{}, [], [], [], null, {}, true, []];
  }
  const [faults, faultCutoff] = faultLinkagesFromExtract(
    extractForBucket,
    observationDate,
  );
  const rawCaveats = extractForBucket["caveats"];
  const extractCaveats: MutableExtractRecord[] = Array.isArray(rawCaveats)
    ? rawCaveats.filter(isRecord).map((item) => ({ ...item }))
    : [];
  return [
    ae18BaselineForThemes(extractForBucket, observationDate),
    regimeMarkersFromExtract(extractForBucket, observationDate),
    astSnapshotsFromExtract(extractForBucket, observationDate),
    faults,
    faultCutoff,
    jevCandidatesFromExtract(extractForBucket, observationDate),
    faultTelemetryAvailable(extractForBucket),
    extractCaveats,
  ];
}

export function indexExtractInputs(
  extractData: ExtractRecord | null | undefined,
  extractByBucket: Readonly<Record<string, ExtractRecord>> | null | undefined,
): [Record<string, ExtractRecord>, [string, ExtractRecord][]] {
  const indexed: Record<string, ExtractRecord> = {};
  const allExtracts: [string, ExtractRecord][] = [];
  const seenRefs = new Set<ExtractRecord>();
  const entries: [string, unknown][] = [];
  if (isRecord(extractByBucket)) {
    for (const [k, v] of Object.entries(extractByBucket)) {
      entries.push([k, v]);
    }
  }
  if (isRecord(extractData)) {
    entries.push(["", extractData]);
  }
  for (const [rawKey, payload] of entries) {
    if (!isRecord(payload)) continue;
    const bName = (
      rawKey || getTruthyString(payload, "project_bucket", "")
    ).trim();
    if (bName) indexed[bName] = payload;
    if (!seenRefs.has(payload)) {
      seenRefs.add(payload);
      allExtracts.push([bName, payload]);
    }
  }
  return [indexed, allExtracts];
}
