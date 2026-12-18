/**
 * ClickHouse enrichment and telemetry capture-window queries for Stage 1 extraction.
 *
 * Parity port of ClickHouse enrichment in `src/agent_introspection/diagnosis/extract.py`.
 */

import { SNAPSHOT_DAYS, sqlString, type SqlRunner } from "../facts/store";
import type { RawRecord } from "./extract-bridges-paths";
import {
  EXTRACT_PAGE_ROWS,
  FAILURE_CURSOR_KEYS,
  STALE_CAPTURE_SECONDS,
  TASK_CURSOR_KEYS,
  WINDOW_CURSOR_KEYS,
  buildCaptureWindowSql,
  buildFailureSql,
  buildTaskProvenanceSql,
  buildWindowSql,
  dateBoundsClause,
  sessionEditedFiles,
} from "./extract-clickhouse-sql";
import {
  buildCorrectionTelemetry,
  buildFailureTelemetry,
} from "./extract-clickhouse-telemetry";
import { sanitizeText } from "./extract-sources";
import {
  compareCodePoints,
  formatTimestampUtc,
  parseTimestampUtc,
} from "./fault-linkage-time";
import { pagedRows, queryRows, validateDb } from "./sql";

export { EXTRACT_PAGE_ROWS, STALE_CAPTURE_SECONDS };

export interface ExtractCaveat {
  readonly code: string;
  readonly message: string;
}

export interface ClickHouseExtractData {
  readonly sessionWindows: Record<string, unknown>[];
  readonly telemetryEvents: Record<string, unknown>[];
  readonly taskRows: Record<string, unknown>[];
  readonly chEnriched: boolean;
  readonly caveats: ExtractCaveat[];
}

function compareWindowRows(a: RawRecord, b: RawRecord): number {
  const startA = a["start_ts"] ? String(a["start_ts"]) : "";
  const startB = b["start_ts"] ? String(b["start_ts"]) : "";
  const sessA =
    a["session_id"] === undefined || a["session_id"] === null
      ? "None"
      : String(a["session_id"]);
  const sessB =
    b["session_id"] === undefined || b["session_id"] === null
      ? "None"
      : String(b["session_id"]);
  return compareCodePoints(startA, startB) || compareCodePoints(sessA, sessB);
}

function buildTelemetryCaveats(
  unknownOutcomes: number,
  unattributedTargetless: number,
): ExtractCaveat[] {
  const caveats: ExtractCaveat[] = [];
  if (unknownOutcomes > 0) {
    caveats.push({
      code: "unknown_tool_outcomes",
      message:
        `${unknownOutcomes} tool call target(s) had no recorded outcome ` +
        "and were not counted as failures.",
    });
  }
  if (unattributedTargetless > 0) {
    caveats.push({
      code: "unattributed_targetless_failures",
      message:
        `${unattributedTargetless} targetless failed tool call(s) occurred in sessions ` +
        "with no recorded edited files and could not be linked to files.",
    });
  }
  return caveats;
}

export async function fetchExtractClickhouse(
  run: SqlRunner | null,
  projectBucket: string,
  since: string | null,
  until: string | null,
  database: string,
): Promise<ClickHouseExtractData> {
  if (run === null) {
    return {
      sessionWindows: [],
      telemetryEvents: [],
      taskRows: [],
      chEnriched: false,
      caveats: [],
    };
  }
  const db = validateDb(database);
  const bucketLit = sqlString(projectBucket);
  const bounds = dateBoundsClause("ts", since, until);
  const failureBounds = dateBoundsClause("t.ts", since, until);
  let winRows: Record<string, unknown>[];
  let failRows: Record<string, unknown>[];
  let taskRows: Record<string, unknown>[];
  try {
    winRows = await pagedRows(
      run,
      (after) => buildWindowSql(db, bucketLit, bounds, after),
      WINDOW_CURSOR_KEYS,
      { pageRows: EXTRACT_PAGE_ROWS },
    );
    failRows = await pagedRows(
      run,
      (after) => buildFailureSql(db, bucketLit, failureBounds, after),
      FAILURE_CURSOR_KEYS,
      { pageRows: EXTRACT_PAGE_ROWS },
    );
    taskRows = await pagedRows(
      run,
      (after) => buildTaskProvenanceSql(db, bucketLit, since, until, after),
      TASK_CURSOR_KEYS,
      { pageRows: EXTRACT_PAGE_ROWS },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      sessionWindows: [],
      telemetryEvents: [],
      taskRows: [],
      chEnriched: false,
      caveats: [
        {
          code: "clickhouse_unavailable",
          message: sanitizeText(`ClickHouse enrichment skipped: ${msg}`),
        },
      ],
    };
  }
  winRows.sort(compareWindowRows);
  const editedBySession = sessionEditedFiles(winRows);
  const { events, unknownOutcomes, unattributedTargetless } =
    buildFailureTelemetry(failRows, editedBySession, projectBucket);
  events.push(
    ...buildCorrectionTelemetry(taskRows, editedBySession, projectBucket),
  );
  return {
    sessionWindows: winRows,
    telemetryEvents: events,
    taskRows,
    chEnriched: true,
    caveats: buildTelemetryCaveats(unknownOutcomes, unattributedTargetless),
  };
}

function parseCaptureWindowRow(
  row: RawRecord,
): readonly [number, number] | null {
  const rawCount = row["row_count"];
  const firstRaw = String(row["first_ts"] ?? "").trim();
  const lastRaw = String(row["last_ts"] ?? "").trim();
  if (
    (rawCount !== null &&
      rawCount !== undefined &&
      String(rawCount).trim() === "0") ||
    !firstRaw ||
    !lastRaw
  ) {
    return null;
  }
  try {
    const firstEpoch = parseTimestampUtc(firstRaw);
    const lastEpoch = parseTimestampUtc(lastRaw);
    return firstEpoch <= lastEpoch ? [firstEpoch, lastEpoch] : null;
  } catch {
    return null;
  }
}

async function telemetryCaptureWindow(
  run: SqlRunner,
  database: string,
): Promise<readonly [number, number] | null> {
  const db = validateDb(database);
  try {
    const rows = await queryRows(run, buildCaptureWindowSql(db));
    return rows.length > 0 ? parseCaptureWindowRow(rows[0]!) : null;
  } catch {
    return null;
  }
}

export async function resolveTelemetryCoverage(
  run: SqlRunner | null,
  database: string,
  options: {
    readonly chEnriched: boolean;
    readonly nowEpoch: number;
    readonly caveats: ExtractCaveat[];
  },
): Promise<readonly [string | null, string | null]> {
  if (run === null || !options.chEnriched) return [null, null];
  const window = await telemetryCaptureWindow(run, database);
  if (window === null) {
    options.caveats.push({
      code: "telemetry_capture_empty",
      message:
        "ClickHouse tool_calls_snapshot has no captured telemetry rows; " +
        "fault linkage is reported as git_only.",
    });
    return [null, null];
  }
  const [firstCapture, lastCapture] = window;
  const startEpoch = Math.max(
    firstCapture,
    options.nowEpoch - SNAPSHOT_DAYS * 86_400,
  );
  if (startEpoch > lastCapture) {
    options.caveats.push({
      code: "telemetry_capture_empty",
      message:
        "ClickHouse tool_calls_snapshot has no retained telemetry within the " +
        `${SNAPSHOT_DAYS}-day snapshot window; fault linkage is reported as git_only.`,
    });
    return [null, null];
  }
  return [formatTimestampUtc(startEpoch), formatTimestampUtc(lastCapture)];
}
