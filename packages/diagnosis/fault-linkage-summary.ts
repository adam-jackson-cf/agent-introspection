/**
 * Stratified summary aggregation for AE-16 fault-linkage records.
 */

import {
  WINDOW_NAMES,
  WINDOW_SECONDS,
  compareCodePoints,
  formatTimestampUtc,
  parseTimestampUtc,
  roundHalfEven,
  tupleKey,
  type WindowName,
} from "./fault-linkage-time";
import {
  faultLinkageWindowFor,
  windowHasFault,
  type FaultGroupSummary,
  type FaultLinkageRecord,
  type FaultLinkageSummary,
  type FaultStratumSummary,
  type SummarizeFaultLinkageOptions,
  type WindowFaultCounts,
  type WindowFaultSummary,
} from "./fault-linkage-types";

interface WindowRollup {
  anyFault: number;
  toolFailEntities: number;
  correctionEntities: number;
  verifyEntities: number;
  buildEntities: number;
  revertEntities: number;
  followupEntities: number;
  toolFailures: number;
  userCorrections: number;
  verifyFailures: number;
  buildErrors: number;
  revertsOrFixups: number;
  followupCommits: number;
  totalChurn: number;
  totalSessions: number;
}

interface StratumGroup {
  readonly change_type: string;
  readonly model: string;
  readonly effort: string;
  readonly harness: string;
  readonly post_compaction: boolean;
  readonly records: FaultLinkageRecord[];
}

function rate(numerator: number, denominator: number): number {
  return denominator > 0 ? roundHalfEven(numerator / denominator, 6) : 0.0;
}

function isWindowComplete(
  record: FaultLinkageRecord,
  windowName: WindowName,
  cutoffEpoch: number | null,
): boolean {
  if (cutoffEpoch === null) return true;
  return (
    parseTimestampUtc(record.commit_ts) + WINDOW_SECONDS[windowName] <=
    cutoffEpoch
  );
}

function accumulateWindows(
  windows: readonly WindowFaultCounts[],
): WindowRollup {
  const acc: WindowRollup = {
    anyFault: 0,
    toolFailEntities: 0,
    correctionEntities: 0,
    verifyEntities: 0,
    buildEntities: 0,
    revertEntities: 0,
    followupEntities: 0,
    toolFailures: 0,
    userCorrections: 0,
    verifyFailures: 0,
    buildErrors: 0,
    revertsOrFixups: 0,
    followupCommits: 0,
    totalChurn: 0,
    totalSessions: 0,
  };
  for (const win of windows) {
    if (windowHasFault(win)) acc.anyFault += 1;
    if (win.tool_failures > 0) acc.toolFailEntities += 1;
    if (win.user_corrections > 0) acc.correctionEntities += 1;
    if (win.verify_failures > 0) acc.verifyEntities += 1;
    if (win.build_errors > 0) acc.buildEntities += 1;
    if (win.reverts_or_fixups > 0) acc.revertEntities += 1;
    if (win.followup_commits > 0) acc.followupEntities += 1;
    acc.toolFailures += win.tool_failures;
    acc.userCorrections += win.user_corrections;
    acc.verifyFailures += win.verify_failures;
    acc.buildErrors += win.build_errors;
    acc.revertsOrFixups += win.reverts_or_fixups;
    acc.followupCommits += win.followup_commits;
    acc.totalChurn += win.rework_churn_lines;
    acc.totalSessions += win.distinct_sessions_to_stabilize;
  }
  return acc;
}

function maskTelemetryFields(summary: WindowFaultSummary): WindowFaultSummary {
  return {
    ...summary,
    entities_with_any_fault: null,
    any_fault_rate: null,
    tool_failures: null,
    tool_failure_rate: null,
    user_corrections: null,
    user_correction_rate: null,
    verify_failures: null,
    verify_failure_rate: null,
    build_errors: null,
    build_error_rate: null,
    mean_sessions_to_stabilize: null,
  };
}

function summarizeWindowSlice(
  records: readonly FaultLinkageRecord[],
  windowName: WindowName,
  cutoffEpoch: number | null,
  telemetryMeasured: boolean,
): WindowFaultSummary {
  const eligible = records.filter((rec) =>
    isWindowComplete(rec, windowName, cutoffEpoch),
  );
  const count = eligible.length;
  const acc = accumulateWindows(
    eligible.map((rec) => faultLinkageWindowFor(rec, windowName)),
  );
  const summary: WindowFaultSummary = {
    eligible_entities: count,
    excluded_incomplete_window: records.length - count,
    entities_with_any_fault: acc.anyFault,
    any_fault_rate: rate(acc.anyFault, count),
    tool_failures: acc.toolFailures,
    tool_failure_rate: rate(acc.toolFailEntities, count),
    user_corrections: acc.userCorrections,
    user_correction_rate: rate(acc.correctionEntities, count),
    verify_failures: acc.verifyFailures,
    verify_failure_rate: rate(acc.verifyEntities, count),
    build_errors: acc.buildErrors,
    build_error_rate: rate(acc.buildEntities, count),
    reverts_or_fixups: acc.revertsOrFixups,
    revert_or_fixup_rate: rate(acc.revertEntities, count),
    followup_commits: acc.followupCommits,
    followup_commit_rate: rate(acc.followupEntities, count),
    rework_churn_lines: acc.totalChurn,
    mean_rework_churn_lines: rate(acc.totalChurn, count),
    mean_sessions_to_stabilize: rate(acc.totalSessions, count),
  };
  return telemetryMeasured ? summary : maskTelemetryFields(summary);
}

function sumBy<T>(items: readonly T[], fn: (item: T) => number): number {
  let total = 0;
  for (const item of items) total += fn(item);
  return total;
}

function summarizeGroup(
  records: readonly FaultLinkageRecord[],
  cutoffEpoch: number | null,
  telemetryMeasured: boolean,
): FaultGroupSummary {
  const count = records.length;
  const ratcheted = records.filter(
    (rec) => rec.complexity_ratchet_streak > 0,
  ).length;
  const eligible7d = records.filter((rec) =>
    isWindowComplete(rec, "7d", cutoffEpoch),
  );
  const eligible30d = records.filter((rec) =>
    isWindowComplete(rec, "30d", cutoffEpoch),
  );
  return {
    entity_count: count,
    windows: {
      "24h": summarizeWindowSlice(
        records,
        WINDOW_NAMES[0],
        cutoffEpoch,
        telemetryMeasured,
      ),
      "7d": summarizeWindowSlice(
        records,
        WINDOW_NAMES[1],
        cutoffEpoch,
        telemetryMeasured,
      ),
      "30d": summarizeWindowSlice(
        records,
        WINDOW_NAMES[2],
        cutoffEpoch,
        telemetryMeasured,
      ),
    },
    ratchet_rate: rate(ratcheted, count),
    mean_ratchet_streak: rate(
      sumBy(records, (rec) => rec.complexity_ratchet_streak),
      count,
    ),
    mean_net_complexity_delta_30d: rate(
      sumBy(eligible30d, (rec) => rec.net_complexity_delta_30d),
      eligible30d.length,
    ),
    mean_test_maintenance_drag_7d: rate(
      sumBy(eligible7d, (rec) => rec.test_maintenance_drag_7d),
      eligible7d.length,
    ),
    mean_test_maintenance_drag_30d: rate(
      sumBy(eligible30d, (rec) => rec.test_maintenance_drag_30d),
      eligible30d.length,
    ),
  };
}

function compareStrata(a: StratumGroup, b: StratumGroup): number {
  return (
    compareCodePoints(a.change_type, b.change_type) ||
    compareCodePoints(a.model, b.model) ||
    compareCodePoints(a.effort, b.effort) ||
    compareCodePoints(a.harness, b.harness) ||
    Number(a.post_compaction) - Number(b.post_compaction)
  );
}

/** Stratify AE-16 fault rates by `(change_type, model, effort, harness, post_compaction)`. */
export function summarizeFaultLinkage(
  records: readonly FaultLinkageRecord[],
  options: SummarizeFaultLinkageOptions = {},
): FaultLinkageSummary {
  const cutoffEpoch =
    options.observationCutoff !== undefined &&
    options.observationCutoff !== null
      ? parseTimestampUtc(options.observationCutoff)
      : null;
  const telemetryMeasured = options.telemetryMeasured ?? true;

  const groups = new Map<string, StratumGroup>();
  for (const rec of records) {
    const key = tupleKey(
      rec.change_type,
      rec.model,
      rec.effort,
      rec.harness,
      rec.post_compaction,
    );
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        change_type: rec.change_type,
        model: rec.model,
        effort: rec.effort,
        harness: rec.harness,
        post_compaction: rec.post_compaction,
        records: [],
      };
      groups.set(key, group);
    }
    group.records.push(rec);
  }

  const orderedGroups = [...groups.values()].sort(compareStrata);
  const byStratum: FaultStratumSummary[] = orderedGroups.map((group) => ({
    change_type: group.change_type,
    model: group.model,
    effort: group.effort,
    harness: group.harness,
    post_compaction: group.post_compaction,
    ...summarizeGroup(group.records, cutoffEpoch, telemetryMeasured),
  }));

  const overall = summarizeGroup(records, cutoffEpoch, telemetryMeasured);
  if (cutoffEpoch !== null) {
    return {
      total_entities: records.length,
      overall,
      by_stratum: byStratum,
      observation_cutoff: formatTimestampUtc(cutoffEpoch),
    };
  }
  return {
    total_entities: records.length,
    overall,
    by_stratum: byStratum,
  };
}
