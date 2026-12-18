/**
 * Failure and user-correction telemetry event builders for Stage 1 extraction.
 *
 * Parity port of telemetry row expansion in `src/agent_introspection/diagnosis/extract.py`.
 */

import type { RawRecord } from "./extract-bridges-paths";
import { isCorrected, mapToolFailureKind } from "./extract-clickhouse-sql";
import { tupleKey } from "./fault-linkage-time";

interface FailureRowMeta {
  readonly sessionId: string;
  readonly callId: string;
  readonly ts: string;
  readonly eventKind: string;
}

function extractFailureMeta(row: RawRecord, ts: string): FailureRowMeta {
  return {
    sessionId: row["session_id"] ? String(row["session_id"]) : "",
    callId: row["call_id"] ? String(row["call_id"]) : "",
    ts,
    eventKind: mapToolFailureKind(
      row["action_kind"] ? String(row["action_kind"]) : "",
      row["error_category"] ? String(row["error_category"]) : "",
    ),
  };
}

function appendTargetlessFailure(
  meta: FailureRowMeta,
  editedBySession: ReadonlyMap<string, readonly string[]>,
  projectBucket: string,
  seen: Set<string>,
  events: Record<string, unknown>[],
): boolean {
  const sessionFiles = editedBySession.get(meta.sessionId) ?? [];
  if (sessionFiles.length === 0) return false;
  for (const editedPath of sessionFiles) {
    const key = tupleKey(
      meta.sessionId,
      meta.callId,
      meta.ts,
      meta.eventKind,
      editedPath,
    );
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({
      project_bucket: projectBucket,
      file_path: editedPath,
      ts: meta.ts,
      event_kind: meta.eventKind,
      session_id: meta.sessionId,
    });
  }
  return true;
}

export function buildFailureTelemetry(
  failRows: readonly RawRecord[],
  editedBySession: ReadonlyMap<string, readonly string[]>,
  projectBucket: string,
): {
  readonly events: Record<string, unknown>[];
  readonly unknownOutcomes: number;
  readonly unattributedTargetless: number;
} {
  const events: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let unknownOutcomes = 0;
  let unattributedTargetless = 0;
  for (const row of failRows) {
    const outcome = row["outcome"];
    if (outcome === "unknown") {
      unknownOutcomes += 1;
      continue;
    }
    const ts = row["ts"] ? String(row["ts"]) : "";
    if (outcome !== "failed" || !ts) continue;
    const meta = extractFailureMeta(row, ts);
    const filePath = row["file_path"] ? String(row["file_path"]) : "";
    if (filePath) {
      seen.add(
        tupleKey(
          meta.sessionId,
          meta.callId,
          meta.ts,
          meta.eventKind,
          filePath,
        ),
      );
      events.push({
        project_bucket: projectBucket,
        file_path: filePath,
        ts: meta.ts,
        event_kind: meta.eventKind,
        session_id: meta.sessionId,
      });
    } else if (
      !appendTargetlessFailure(
        meta,
        editedBySession,
        projectBucket,
        seen,
        events,
      )
    ) {
      unattributedTargetless += 1;
    }
  }
  return { events, unknownOutcomes, unattributedTargetless };
}

function appendCorrectionForSession(
  ctx: {
    readonly sessionId: string;
    readonly ts: string;
    readonly projectBucket: string;
  },
  sessionFiles: readonly string[],
  seen: Set<string>,
  events: Record<string, unknown>[],
): void {
  for (const editedPath of sessionFiles) {
    const key = tupleKey(ctx.sessionId, ctx.ts, editedPath);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({
      project_bucket: ctx.projectBucket,
      file_path: editedPath,
      ts: ctx.ts,
      event_kind: "user_correction",
      session_id: ctx.sessionId,
    });
  }
}

export function buildCorrectionTelemetry(
  taskRows: readonly RawRecord[],
  editedBySession: ReadonlyMap<string, readonly string[]>,
  projectBucket: string,
): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const row of taskRows) {
    if (!isCorrected(row["corrected_next"])) continue;
    const sessionId = row["session_id"] ? String(row["session_id"]) : "";
    const ts = String(row["end_ts"] || row["start_ts"] || "");
    const sessionFiles = editedBySession.get(sessionId) ?? [];
    if (!sessionId || !ts || sessionFiles.length === 0) continue;
    appendCorrectionForSession(
      { sessionId, ts, projectBucket },
      sessionFiles,
      seen,
      events,
    );
  }
  return events;
}
