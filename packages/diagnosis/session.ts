/**
 * Annotated per-task Facts v2 trajectory and compressed phase summary for `diagnose session`.
 *
 * Parity port of `src/agent_introspection/diagnosis/session.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { DATABASE } from "../facts/registry";
import { SNAPSHOT_DAYS } from "../facts/schema-constants";
import { attributeSessionCalls } from "./session-calls";
import {
  type SessionSummaryStats,
  type SessionTaskEntry,
  type SessionUsageEntry,
  type UnassignedSection,
  buildSessionSummary,
  buildUnassignedSection,
  sessionTaskEntry,
  summarizeSessionUsage,
} from "./session-format";
import {
  type SessionScope,
  sessionHasPreHorizonData,
  sessionHorizonMetadata,
} from "./session-horizon";
import {
  SafetyPage,
  type SessionSafetySummary,
  loadSessionSafety,
} from "./session-safety";
import {
  type UserSignalsSummary,
  loadSessionTelemetry,
  sessionTasks,
} from "./session-sql";
import { validateDb } from "./sql";

export {
  SafetyPage,
  type SafetyEventEntry,
  type SafetyPageOptions,
  type SessionSafetySummary,
} from "./session-safety";
export {
  PHASE_ALIAS,
  attributeSessionCalls,
  buildTaskWindows,
  compressPhases,
  matchCallWindow,
  parseTsSeconds,
  phaseToken,
  toolErrorEntry,
  unassignedCallEntry,
  type PhaseRun,
  type TaskWindow,
  type ToolErrorEntry,
  type UnassignedCallEntry,
} from "./session-calls";
export {
  applyReasoningFallback,
  buildSessionSummary,
  buildUnassignedSection,
  sessionTaskEntry,
  summarizeSessionUsage,
  type SessionSummaryStats,
  type SessionTaskEntry,
  type SessionTokenTotals,
  type SessionUsageEntry,
  type UnassignedSection,
} from "./session-format";
export { type UserSignalsSummary } from "./session-sql";

export interface SessionOptions {
  readonly harness: string;
  readonly sessionId: string;
  readonly database?: string | undefined;
  readonly safetyPage?: SafetyPage | undefined;
}

export interface SessionResult {
  readonly harness: string;
  readonly session_id: string;
  readonly source: "snapshot" | "live";
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly snapshot_horizon_days: number;
  readonly predates_snapshot: boolean;
  readonly straddles_snapshot: boolean;
  readonly horizon_note: string | null;
  readonly task_count: number;
  readonly summary: SessionSummaryStats;
  readonly usage: SessionUsageEntry[];
  readonly user_signals: UserSignalsSummary;
  readonly safety_events: SessionSafetySummary;
  readonly tasks: SessionTaskEntry[];
  readonly unassigned_tool_calls: UnassignedSection;
}

/** Annotated per-task Facts v2 trajectory and compressed phase summary for one session. */
export async function session(
  run: SqlRunner,
  options: SessionOptions,
): Promise<SessionResult> {
  const db = validateDb(options.database ?? DATABASE);
  const { harness, sessionId } = options;
  if (!harness.trim() || !sessionId.trim()) {
    throw new RangeError("harness and session_id must be non-empty");
  }
  const page = options.safetyPage ?? new SafetyPage();
  const baseScope: SessionScope = {
    db,
    hLit: sqlString(harness),
    sLit: sqlString(sessionId),
    useLive: false,
    tsPrefix: "",
  };
  const taskRows = await sessionTasks(run, baseScope);
  const hasPreHorizon = await sessionHasPreHorizonData(
    run,
    baseScope.db,
    baseScope.hLit,
    baseScope.sLit,
  );
  const telemetry = await loadSessionTelemetry(
    run,
    baseScope,
    taskRows,
    hasPreHorizon,
  );
  const [safetySummary, bucketInfo] = await loadSessionSafety(
    run,
    baseScope,
    page,
    taskRows,
  );
  const [callsByTask, unassignedCalls] = attributeSessionCalls(
    taskRows,
    telemetry.calls,
  );
  const annotated = taskRows.map((task) =>
    sessionTaskEntry(task, callsByTask.get(String(task["task_id"])) ?? []),
  );
  const [predates, straddles, horizonNote] = sessionHorizonMetadata(
    hasPreHorizon,
    annotated.length,
  );
  const [usage, tokenTotals] = summarizeSessionUsage(
    telemetry.usageRows,
    taskRows,
  );
  const unassigned = buildUnassignedSection(unassignedCalls);
  return {
    harness,
    session_id: sessionId,
    source: telemetry.source,
    project_bucket: bucketInfo[0],
    bucket_class: bucketInfo[1],
    snapshot_horizon_days: SNAPSHOT_DAYS,
    predates_snapshot: predates,
    straddles_snapshot: straddles,
    horizon_note: horizonNote,
    task_count: annotated.length,
    summary: buildSessionSummary(annotated, unassigned, tokenTotals, {
      safetyEvents: safetySummary.total_events,
      userSignals: telemetry.userSignals.total_signals,
    }),
    usage,
    user_signals: telemetry.userSignals,
    safety_events: safetySummary,
    tasks: annotated,
    unassigned_tool_calls: unassigned,
  };
}
