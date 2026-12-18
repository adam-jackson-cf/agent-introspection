/**
 * Jev-guard daily policy audit and labels bridge (AE-12/AE-17, P5-safe).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import {
  DATE_STEM_RE,
  coerceBridgeBool,
  coerceOptionalFloat,
  extractTsEpoch,
  fileStem,
  firstPresent,
  incrementCounter,
  isRecord,
  parseEpochBounds,
  sanitizeMetaStr,
  sortedCounterRecord,
  walkFilesRecursive,
  withinBounds,
  type EpochBounds,
  type TimeWindowOptions,
} from "./bridges-shared";
import { compareCodePoints } from "./fault-linkage-time";

export interface JevGuardEvent {
  readonly ts: string;
  readonly policy: string;
  readonly decision: string;
  readonly score: number | null;
  readonly label: string | null;
  readonly shadow_mode: boolean;
  readonly latency_ms: number | null;
}

export interface JevGuardSummary {
  readonly by_policy: Record<string, number>;
  readonly by_decision: Record<string, number>;
  readonly shadow_count: number;
  readonly enforced_count: number;
}

export interface JevGuardBridgeResult {
  readonly bridge: "jev_guard";
  readonly anchor: "AE-12/AE-17";
  readonly status: "ok" | "empty" | "missing";
  readonly sources_found: number;
  readonly sources_missing: number;
  readonly malformed_rows: number;
  readonly event_count: number;
  readonly label_count: number;
  readonly events: readonly JevGuardEvent[];
  readonly labels: readonly JevGuardEvent[];
  readonly summary: JevGuardSummary;
}

interface ExtractedJevRow {
  readonly record: JevGuardEvent;
  readonly eventId: string;
}

function extractJevRow(
  row: Readonly<Record<string, unknown>>,
  defaultPolicy: string,
  fallbackIso: string | null,
  bounds: EpochBounds,
): ExtractedJevRow | null {
  const parsedTs = extractTsEpoch(
    row,
    ["ts", "timestamp", "created_at", "time"],
    fallbackIso,
  );
  if (parsedTs === null) return null;
  const [epoch, tsIso] = parsedTs;
  if (!withinBounds(epoch, bounds)) return null;
  const rawLabel = firstPresent(row, [
    "label",
    "human_label",
    "ground_truth",
    "predicted_label",
  ]);
  const labelVal = rawLabel !== null ? sanitizeMetaStr(rawLabel) : null;
  const eventId = sanitizeMetaStr(
    firstPresent(row, ["event_id", "audit_id", "id"]),
  );
  const record: JevGuardEvent = {
    ts: tsIso,
    policy: sanitizeMetaStr(
      firstPresent(row, ["policy", "policy_name", "guard"]),
      { defaultValue: defaultPolicy },
    ),
    decision: sanitizeMetaStr(
      firstPresent(row, ["decision", "action", "verdict", "outcome"]),
      { defaultValue: "unknown", lower: true },
    ),
    score: coerceOptionalFloat(
      firstPresent(row, ["score", "confidence", "probability"]),
    ),
    label: labelVal || null,
    shadow_mode: coerceBridgeBool(
      firstPresent(row, ["shadow_mode", "shadowMode", "shadow", "dry_run"]),
    ),
    latency_ms: coerceOptionalFloat(
      firstPresent(row, [
        "latency_ms",
        "latencyMs",
        "duration_ms",
        "durationMs",
      ]),
    ),
  };
  return { record, eventId };
}

function readJevJsonlFile(
  filePath: string,
  defaultPolicy: string,
  bounds: EpochBounds,
): { readonly rows: ExtractedJevRow[]; readonly malformed: number } {
  const stem = fileStem(filePath);
  const fallbackIso = DATE_STEM_RE.test(stem) ? `${stem}T00:00:00Z` : null;
  const rows: ExtractedJevRow[] = [];
  let malformed = 0;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim();
    if (!stripped) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(stripped);
    } catch {
      malformed += 1;
      continue;
    }
    if (!isRecord(payload)) {
      malformed += 1;
      continue;
    }
    const extracted = extractJevRow(
      payload,
      defaultPolicy,
      fallbackIso,
      bounds,
    );
    if (extracted !== null) rows.push(extracted);
  }
  return { rows, malformed };
}

function missingJevResult(): JevGuardBridgeResult {
  return {
    bridge: "jev_guard",
    anchor: "AE-12/AE-17",
    status: "missing",
    sources_found: 0,
    sources_missing: 1,
    malformed_rows: 0,
    event_count: 0,
    label_count: 0,
    events: [],
    labels: [],
    summary: {
      by_policy: {},
      by_decision: {},
      shadow_count: 0,
      enforced_count: 0,
    },
  };
}

function compareJevEvents(a: JevGuardEvent, b: JevGuardEvent): number {
  return (
    compareCodePoints(a.ts, b.ts) ||
    compareCodePoints(a.policy, b.policy) ||
    compareCodePoints(a.decision, b.decision)
  );
}

function compareJevLabels(a: JevGuardEvent, b: JevGuardEvent): number {
  return (
    compareCodePoints(a.ts, b.ts) ||
    compareCodePoints(a.policy, b.policy) ||
    compareCodePoints(a.label ?? "", b.label ?? "")
  );
}

function summarizeJevEvents(events: readonly JevGuardEvent[]): JevGuardSummary {
  const byPolicy = new Map<string, number>();
  const byDecision = new Map<string, number>();
  let shadowCount = 0;
  for (const event of events) {
    if (event.policy) incrementCounter(byPolicy, event.policy);
    incrementCounter(byDecision, event.decision);
    if (event.shadow_mode) shadowCount += 1;
  }
  return {
    by_policy: sortedCounterRecord(byPolicy),
    by_decision: sortedCounterRecord(byDecision),
    shadow_count: shadowCount,
    enforced_count: events.length - shadowCount,
  };
}

function collectJevFiles(
  rootDir: string,
  jsonlFiles: readonly string[],
  bounds: EpochBounds,
): {
  readonly rawEvents: ExtractedJevRow[];
  readonly labels: JevGuardEvent[];
  readonly labelsById: Map<string, string>;
  readonly malformed: number;
} {
  const rawEvents: ExtractedJevRow[] = [];
  const labels: JevGuardEvent[] = [];
  const labelsById = new Map<string, string>();
  let malformed = 0;
  for (const filePath of jsonlFiles) {
    const relParts = relative(rootDir, filePath).split(sep).filter(Boolean);
    const defaultPolicy =
      relParts.length >= 2 ? sanitizeMetaStr(relParts[0]) : "";
    const { rows, malformed: bad } = readJevJsonlFile(
      filePath,
      defaultPolicy,
      bounds,
    );
    malformed += bad;
    if (basename(filePath) === "labels.jsonl") {
      for (const { record, eventId } of rows) {
        labels.push(record);
        if (eventId && record.label) labelsById.set(eventId, record.label);
      }
    } else {
      rawEvents.push(...rows);
    }
  }
  return { rawEvents, labels, labelsById, malformed };
}

/** Read jev-guard daily policy audit logs and `labels.jsonl` (AE-12/AE-17, metadata-only). */
export function readJevGuardAudit(
  rootDir: string,
  options: TimeWindowOptions = {},
): JevGuardBridgeResult {
  const bounds = parseEpochBounds(options.since, options.until);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    return missingJevResult();
  }
  const jsonlFiles = walkFilesRecursive(rootDir).filter((filePath) =>
    filePath.endsWith(".jsonl"),
  );
  const { rawEvents, labels, labelsById, malformed } = collectJevFiles(
    rootDir,
    jsonlFiles,
    bounds,
  );
  const resolvedEvents = rawEvents.map(({ record, eventId }) => {
    const mappedLabel =
      record.label === null && eventId ? labelsById.get(eventId) : undefined;
    return mappedLabel !== undefined
      ? { ...record, label: mappedLabel }
      : record;
  });
  const events = [...resolvedEvents].sort(compareJevEvents);
  const sortedLabels = [...labels].sort(compareJevLabels);
  return {
    bridge: "jev_guard",
    anchor: "AE-12/AE-17",
    status: jsonlFiles.length > 0 ? "ok" : "empty",
    sources_found: jsonlFiles.length,
    sources_missing: 0,
    malformed_rows: malformed,
    event_count: events.length,
    label_count: sortedLabels.length,
    events,
    labels: sortedLabels,
    summary: summarizeJevEvents(events),
  };
}
