/**
 * Data types, mapping coercers, and serializers for AE-16 fault linkage.
 */

import {
  coerceBool,
  coerceInt,
  coerceOptionalInt,
  coerceStr,
  formatTimestampUtc,
  normalizeEventKind,
  normalizeFilePath,
  parseTimestampUtc,
  type FailureEventKind,
  type TimestampInput,
  type WindowName,
} from "./fault-linkage-time";

export type RawMapping = Readonly<Record<string, unknown>>;

/** Normalized AE-15 symbol/file change record with provenance. */
export interface EntityChange {
  readonly project_bucket: string;
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly file_path: string;
  readonly qualified_name: string;
  readonly is_test_file: boolean;
  readonly change_type: string;
  readonly cognitive_delta: number;
  readonly sloc_delta: number;
  readonly gross_churn_lines: number | null;
  readonly session_id: string;
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly post_compaction: boolean;
  readonly commit_author_mode: string;
}

export type EntityChangeInput = EntityChange | RawMapping;

/** Normalized downstream telemetry failure event (AE-01/03/04/05). */
export interface TelemetryFailureEvent {
  readonly project_bucket: string;
  readonly file_path: string;
  readonly ts: string;
  readonly event_kind: FailureEventKind;
  readonly session_id: string;
  readonly qualified_name: string;
}

export type TelemetryFailureEventInput = TelemetryFailureEvent | RawMapping;

/** Normalized subsequent git commit record (AE-11 revert/fixup or follow-up edit). */
export interface GitFollowupCommit {
  readonly project_bucket: string;
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly file_path: string;
  readonly is_revert_or_fixup: boolean;
  readonly churn_lines: number;
  readonly session_id: string;
  readonly qualified_name: string;
  readonly touched_test_files: readonly string[];
}

export type GitFollowupCommitInput = GitFollowupCommit | RawMapping;

/** Aggregated forward fault counts for a single time window `(commit_ts, commit_ts + W]`. */
export interface WindowFaultCounts {
  readonly tool_failures: number;
  readonly user_corrections: number;
  readonly verify_failures: number;
  readonly build_errors: number;
  readonly reverts_or_fixups: number;
  readonly followup_commits: number;
  readonly rework_churn_lines: number;
  readonly distinct_sessions_to_stabilize: number;
}

/** AE-16 per-entity longitudinal fault-linkage record. */
export interface FaultLinkageRecord {
  readonly project_bucket: string;
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly file_path: string;
  readonly qualified_name: string;
  readonly is_test_file: boolean;
  readonly change_type: string;
  readonly cognitive_delta: number;
  readonly sloc_delta: number;
  readonly session_id: string;
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly post_compaction: boolean;
  readonly commit_author_mode: string;
  readonly window_24h: WindowFaultCounts;
  readonly window_7d: WindowFaultCounts;
  readonly window_30d: WindowFaultCounts;
  readonly complexity_ratchet_streak: number;
  readonly net_complexity_delta_30d: number;
  readonly test_maintenance_drag_7d: number;
  readonly test_maintenance_drag_30d: number;
}

/** Serialized dict representation matching Python `FaultLinkageRecord.to_dict()`. */
export interface FaultLinkageRecordDict extends Omit<
  FaultLinkageRecord,
  "window_24h" | "window_7d" | "window_30d"
> {
  readonly windows: Readonly<Record<WindowName, WindowFaultCounts>>;
}

export interface WindowFaultSummary {
  readonly eligible_entities: number;
  readonly excluded_incomplete_window: number;
  readonly entities_with_any_fault: number | null;
  readonly any_fault_rate: number | null;
  readonly tool_failures: number | null;
  readonly tool_failure_rate: number | null;
  readonly user_corrections: number | null;
  readonly user_correction_rate: number | null;
  readonly verify_failures: number | null;
  readonly verify_failure_rate: number | null;
  readonly build_errors: number | null;
  readonly build_error_rate: number | null;
  readonly reverts_or_fixups: number;
  readonly revert_or_fixup_rate: number;
  readonly followup_commits: number;
  readonly followup_commit_rate: number;
  readonly rework_churn_lines: number;
  readonly mean_rework_churn_lines: number;
  readonly mean_sessions_to_stabilize: number | null;
}

export interface FaultGroupSummary {
  readonly entity_count: number;
  readonly windows: Readonly<Record<WindowName, WindowFaultSummary>>;
  readonly ratchet_rate: number;
  readonly mean_ratchet_streak: number;
  readonly mean_net_complexity_delta_30d: number;
  readonly mean_test_maintenance_drag_7d: number;
  readonly mean_test_maintenance_drag_30d: number;
}

export interface FaultStratumSummary extends FaultGroupSummary {
  readonly change_type: string;
  readonly model: string;
  readonly effort: string;
  readonly harness: string;
  readonly post_compaction: boolean;
}

export interface FaultLinkageSummary {
  readonly total_entities: number;
  readonly overall: FaultGroupSummary;
  readonly by_stratum: readonly FaultStratumSummary[];
  readonly observation_cutoff?: string;
}

export interface SummarizeFaultLinkageOptions {
  readonly observationCutoff?: TimestampInput | null | undefined;
  readonly telemetryMeasured?: boolean | undefined;
}

function parseRawTimestamp(value: unknown): string {
  const raw = value === undefined ? "" : (value as TimestampInput);
  return formatTimestampUtc(parseTimestampUtc(raw));
}

export function entityChangeFromMapping(data: RawMapping): EntityChange {
  const changeType = coerceStr(data["change_type"], "modified") || "modified";
  const authorMode =
    coerceStr(data["commit_author_mode"], "unmatched_commit") ||
    "unmatched_commit";
  return {
    project_bucket: coerceStr(data["project_bucket"]),
    commit_sha: coerceStr(data["commit_sha"]),
    commit_ts: parseRawTimestamp(data["commit_ts"]),
    file_path: normalizeFilePath(coerceStr(data["file_path"])),
    qualified_name: coerceStr(data["qualified_name"]),
    is_test_file: coerceBool(data["is_test_file"]),
    change_type: changeType,
    cognitive_delta: coerceInt(data["cognitive_delta"]),
    sloc_delta: coerceInt(data["sloc_delta"]),
    gross_churn_lines: coerceOptionalInt(data["gross_churn_lines"]),
    session_id: coerceStr(data["session_id"]),
    harness: coerceStr(data["harness"]),
    model: coerceStr(data["model"]),
    effort: coerceStr(data["effort"]),
    post_compaction: coerceBool(data["post_compaction"]),
    commit_author_mode: authorMode,
  };
}

export function entityChangeChurnLines(entity: EntityChange): number {
  if (entity.gross_churn_lines !== null) {
    return Math.max(0, entity.gross_churn_lines);
  }
  return Math.abs(entity.sloc_delta);
}

export function entityChangeToDict(entity: EntityChange): EntityChange {
  return { ...entity };
}

export function telemetryFailureEventFromMapping(
  data: RawMapping,
): TelemetryFailureEvent {
  return {
    project_bucket: coerceStr(data["project_bucket"]),
    file_path: normalizeFilePath(coerceStr(data["file_path"])),
    ts: parseRawTimestamp(data["ts"]),
    event_kind: normalizeEventKind(coerceStr(data["event_kind"])),
    session_id: coerceStr(data["session_id"]),
    qualified_name: coerceStr(data["qualified_name"]),
  };
}

function extractTouchedTestFiles(raw: unknown): readonly string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item) => Boolean(item))
      .map((item) => normalizeFilePath(coerceStr(item)));
  }
  if (raw instanceof Set) {
    const out: string[] = [];
    for (const item of raw) {
      if (item) out.push(normalizeFilePath(coerceStr(item)));
    }
    return out;
  }
  return [];
}

function isRevertOrFixup(data: RawMapping): boolean {
  const commitKind = coerceStr(data["commit_kind"]).toLowerCase();
  return (
    coerceBool(data["is_revert_or_fixup"]) ||
    coerceBool(data["is_revert"]) ||
    coerceBool(data["is_fixup"]) ||
    commitKind === "revert" ||
    commitKind === "fixup"
  );
}

export function gitFollowupCommitFromMapping(
  data: RawMapping,
): GitFollowupCommit {
  const rawTs =
    data["commit_ts"] !== undefined ? data["commit_ts"] : data["ts"];
  return {
    project_bucket: coerceStr(data["project_bucket"]),
    commit_sha: coerceStr(data["commit_sha"]),
    commit_ts: parseRawTimestamp(rawTs),
    file_path: normalizeFilePath(coerceStr(data["file_path"])),
    is_revert_or_fixup: isRevertOrFixup(data),
    churn_lines: Math.max(0, coerceInt(data["churn_lines"])),
    session_id: coerceStr(data["session_id"]),
    qualified_name: coerceStr(data["qualified_name"]),
    touched_test_files: extractTouchedTestFiles(data["touched_test_files"]),
  };
}

export function windowTotalFaults(counts: WindowFaultCounts): number {
  return (
    counts.tool_failures +
    counts.user_corrections +
    counts.verify_failures +
    counts.build_errors +
    counts.reverts_or_fixups
  );
}

export function windowHasFault(counts: WindowFaultCounts): boolean {
  return windowTotalFaults(counts) > 0;
}

export function windowFaultCountsToDict(
  counts: WindowFaultCounts,
): WindowFaultCounts {
  return { ...counts };
}

export function faultLinkageWindowFor(
  record: FaultLinkageRecord,
  name: string,
): WindowFaultCounts {
  if (name === "24h") return record.window_24h;
  if (name === "7d") return record.window_7d;
  if (name === "30d") return record.window_30d;
  throw new Error(`Unknown window name: ${JSON.stringify(name)}`);
}

export function faultLinkageRecordToDict(
  record: FaultLinkageRecord,
): FaultLinkageRecordDict {
  const { window_24h, window_7d, window_30d, ...rest } = record;
  return {
    ...rest,
    windows: {
      "24h": windowFaultCountsToDict(window_24h),
      "7d": windowFaultCountsToDict(window_7d),
      "30d": windowFaultCountsToDict(window_30d),
    },
  };
}
