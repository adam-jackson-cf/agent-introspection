/**
 * AE-16 longitudinal symbol, feature, and test fault-linkage joiner.
 *
 * Performs deterministic forward interval joins over `24h`, `7d`, and `30d`
 * windows strictly matching `(commit_ts, commit_ts + W]` (zero backward
 * leakage) between AE-15 entity changes, telemetry failure events
 * (AE-01/03/04/05), and subsequent git commits (AE-11 reverts/fixups and
 * subsequent AE-15 edits).
 *
 * Exact zero-dependency Node >=18 ESM port of
 * `src/agent_introspection/diagnosis/fault_linkage.py`.
 */

import {
  buildLinkageIndexes,
  sliceForward,
  type LinkageIndexes,
  type MergedCommitFile,
} from "./fault-linkage-index";
import {
  WINDOW_SECONDS,
  parseTimestampUtc,
  tupleKey,
  type FailureEventKind,
} from "./fault-linkage-time";
import {
  entityChangeFromMapping,
  gitFollowupCommitFromMapping,
  telemetryFailureEventFromMapping,
  type EntityChange,
  type EntityChangeInput,
  type FaultLinkageRecord,
  type GitFollowupCommit,
  type GitFollowupCommitInput,
  type RawMapping,
  type TelemetryFailureEvent,
  type TelemetryFailureEventInput,
  type WindowFaultCounts,
} from "./fault-linkage-types";

export { summarizeFaultLinkage } from "./fault-linkage-summary";
export {
  WINDOW_NAMES,
  WINDOW_SECONDS,
  formatTimestampUtc,
  parseTimestampUtc,
  type FailureEventKind,
  type TimestampInput,
  type WindowName,
} from "./fault-linkage-time";
export {
  entityChangeChurnLines,
  entityChangeFromMapping,
  entityChangeToDict,
  faultLinkageRecordToDict,
  faultLinkageWindowFor,
  gitFollowupCommitFromMapping,
  telemetryFailureEventFromMapping,
  windowFaultCountsToDict,
  windowHasFault,
  windowTotalFaults,
  type EntityChange,
  type EntityChangeInput,
  type FaultGroupSummary,
  type FaultLinkageRecord,
  type FaultLinkageRecordDict,
  type FaultLinkageSummary,
  type FaultStratumSummary,
  type GitFollowupCommit,
  type GitFollowupCommitInput,
  type RawMapping,
  type SummarizeFaultLinkageOptions,
  type TelemetryFailureEvent,
  type TelemetryFailureEventInput,
  type WindowFaultCounts,
  type WindowFaultSummary,
} from "./fault-linkage-types";

function commitAppliesToSymbol(
  item: MergedCommitFile,
  entity: EntityChange,
): boolean {
  if (item.commit_sha === entity.commit_sha) return false;
  return (
    item.target_symbols === null ||
    item.target_symbols.size === 0 ||
    item.target_symbols.has(entity.qualified_name)
  );
}

function computeWindowCounts(
  entity: EntityChange,
  commitEpoch: number,
  windowSec: number,
  indexes: LinkageIndexes,
): {
  readonly counts: WindowFaultCounts;
  readonly commits: MergedCommitFile[];
} {
  const endEpoch = commitEpoch + windowSec;
  const fileKey = tupleKey(entity.project_bucket, entity.file_path);
  const telemetrySlice = sliceForward(
    indexes.telemetryByFile.get(fileKey),
    commitEpoch,
    endEpoch,
  );
  const commitSlice = sliceForward(
    indexes.commitsByFile.get(fileKey),
    commitEpoch,
    endEpoch,
  ).filter((item) => commitAppliesToSymbol(item, entity));

  const counts: Record<FailureEventKind, number> = {
    tool_failure: 0,
    user_correction: 0,
    verify_failure: 0,
    build_error: 0,
  };
  const sessions = new Set<string>();
  for (const event of telemetrySlice) {
    if (
      event.qualified_name &&
      event.qualified_name !== entity.qualified_name
    ) {
      continue;
    }
    counts[event.event_kind] += 1;
    if (event.session_id) sessions.add(event.session_id);
  }

  let reverts = 0;
  let churn = 0;
  for (const commit of commitSlice) {
    if (commit.is_revert_or_fixup) reverts += 1;
    churn += commit.churn_lines;
    if (commit.session_id) sessions.add(commit.session_id);
  }

  return {
    counts: {
      tool_failures: counts.tool_failure,
      user_corrections: counts.user_correction,
      verify_failures: counts.verify_failure,
      build_errors: counts.build_error,
      reverts_or_fixups: reverts,
      followup_commits: commitSlice.length,
      rework_churn_lines: churn,
      distinct_sessions_to_stabilize: sessions.size,
    },
    commits: commitSlice,
  };
}

function computeComplexityRatchet(
  entity: EntityChange,
  commitEpoch: number,
  indexes: LinkageIndexes,
): readonly [number, number] {
  const symKey = tupleKey(
    entity.project_bucket,
    entity.file_path,
    entity.qualified_name,
  );
  const subsequent = sliceForward(
    indexes.symbolsByKey.get(symKey),
    commitEpoch,
    commitEpoch + WINDOW_SECONDS["30d"],
  ).filter((item) => item.commit_sha !== entity.commit_sha);

  let netDelta = 0;
  for (const item of subsequent) netDelta += item.cognitive_delta;

  let streak = 0;
  for (const item of subsequent) {
    if (item.cognitive_delta > 0) streak += 1;
    else break;
  }
  return [streak, netDelta];
}

function computeTestMaintenanceDrag(
  entity: EntityChange,
  commitEpoch: number,
  windowSec: number,
  followupCommits: readonly MergedCommitFile[],
  indexes: LinkageIndexes,
): number {
  if (entity.is_test_file) return 0;
  const endEpoch = commitEpoch + windowSec;
  const rewrittenTests = new Set<string>();
  const relevantSessions = new Set<string>();
  if (entity.session_id) relevantSessions.add(entity.session_id);

  for (const commit of followupCommits) {
    for (const testFile of commit.touched_test_files) {
      rewrittenTests.add(testFile);
    }
    if (commit.session_id) relevantSessions.add(commit.session_id);
  }

  for (const sessionId of relevantSessions) {
    const touches = sliceForward(
      indexes.testsBySession.get(tupleKey(entity.project_bucket, sessionId)),
      commitEpoch,
      endEpoch,
    );
    for (const touch of touches) {
      if (touch.commit_sha !== entity.commit_sha) {
        rewrittenTests.add(touch.test_file);
      }
    }
  }
  return rewrittenTests.size;
}

function buildLinkageRecord(
  entity: EntityChange,
  indexes: LinkageIndexes,
): FaultLinkageRecord {
  const commitEpoch = parseTimestampUtc(entity.commit_ts);
  const w24 = computeWindowCounts(
    entity,
    commitEpoch,
    WINDOW_SECONDS["24h"],
    indexes,
  );
  const w7 = computeWindowCounts(
    entity,
    commitEpoch,
    WINDOW_SECONDS["7d"],
    indexes,
  );
  const w30 = computeWindowCounts(
    entity,
    commitEpoch,
    WINDOW_SECONDS["30d"],
    indexes,
  );
  const [streak, netDelta30d] = computeComplexityRatchet(
    entity,
    commitEpoch,
    indexes,
  );
  const drag7d = computeTestMaintenanceDrag(
    entity,
    commitEpoch,
    WINDOW_SECONDS["7d"],
    w7.commits,
    indexes,
  );
  const drag30d = computeTestMaintenanceDrag(
    entity,
    commitEpoch,
    WINDOW_SECONDS["30d"],
    w30.commits,
    indexes,
  );
  return {
    project_bucket: entity.project_bucket,
    commit_sha: entity.commit_sha,
    commit_ts: entity.commit_ts,
    file_path: entity.file_path,
    qualified_name: entity.qualified_name,
    is_test_file: entity.is_test_file,
    change_type: entity.change_type,
    cognitive_delta: entity.cognitive_delta,
    sloc_delta: entity.sloc_delta,
    session_id: entity.session_id,
    harness: entity.harness,
    model: entity.model,
    effort: entity.effort,
    post_compaction: entity.post_compaction,
    commit_author_mode: entity.commit_author_mode,
    window_24h: w24.counts,
    window_7d: w7.counts,
    window_30d: w30.counts,
    complexity_ratchet_streak: streak,
    net_complexity_delta_30d: netDelta30d,
    test_maintenance_drag_7d: drag7d,
    test_maintenance_drag_30d: drag30d,
  };
}

/** Join AE-15 entity changes forward over 24h, 7d, and 30d against failures and git commits. */
export function linkFaults(
  entityChanges: readonly EntityChangeInput[],
  telemetryEvents: readonly TelemetryFailureEventInput[] = [],
  followupCommits: readonly GitFollowupCommitInput[] = [],
): FaultLinkageRecord[] {
  const entities: EntityChange[] = entityChanges.map((item) =>
    entityChangeFromMapping(item as unknown as RawMapping),
  );
  const telemetry: TelemetryFailureEvent[] = telemetryEvents.map((item) =>
    telemetryFailureEventFromMapping(item as unknown as RawMapping),
  );
  const commits: GitFollowupCommit[] = followupCommits.map((item) =>
    gitFollowupCommitFromMapping(item as unknown as RawMapping),
  );
  const indexes = buildLinkageIndexes(entities, telemetry, commits);
  return entities.map((entity) => buildLinkageRecord(entity, indexes));
}
