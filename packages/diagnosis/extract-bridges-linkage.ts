/**
 * Stage 1 task provenance attachment, test-delta splitting, and AE-16 fault linkage builder.
 *
 * Parity port of linkage helpers in `src/agent_introspection/diagnosis/extract_bridges.py`.
 */

import { isTestFile } from "./ast-metrics";
import {
  faultLinkageRecordToDict,
  formatTimestampUtc,
  linkFaults,
  parseTimestampUtc,
  summarizeFaultLinkage,
  type EntityChangeInput,
  type FaultLinkageRecord,
  type FaultLinkageRecordDict,
  type FaultLinkageSummary,
  type GitFollowupCommitInput,
  type TelemetryFailureEventInput,
} from "./fault-linkage";
import { asInt } from "./sql";
import type { RawRecord } from "./extract-bridges-paths";

interface TaskProvenance {
  readonly harness: string;
  readonly model: string;
  readonly effort: string;
  readonly post_compaction: boolean;
}

type TimedTask = readonly [number, RawRecord];

export interface ExtractFaultLinkageRecord extends FaultLinkageRecordDict {
  readonly telemetry_covered: boolean;
}

export interface ExtractFaultLinkageSummary extends FaultLinkageSummary {
  readonly fault_evidence: "telemetry_and_git" | "git_only";
  readonly telemetry_uncovered_entities: number;
  readonly telemetry_uncovered: FaultLinkageSummary;
}

export interface ExtractFaultLinkageBlock {
  readonly observation_cutoff: string;
  readonly telemetry_coverage_start: string | null;
  readonly telemetry_coverage_end: string | null;
  readonly summary: ExtractFaultLinkageSummary;
  readonly records: ExtractFaultLinkageRecord[];
}

export interface BuildFaultLinkageOptions {
  readonly observationCutoff: string;
  readonly telemetryCoverageStart: string | null;
  readonly telemetryCoverageEnd?: string | null | undefined;
}

function strOrEmpty(val: unknown): string {
  return val ? String(val) : "";
}

function strOrDefault(val: unknown, fallback: string): string {
  return val !== undefined && val !== null ? String(val) : fallback;
}

function taskProvenance(
  tasks: readonly TimedTask[],
  commitEpoch: number,
): TaskProvenance {
  const started = tasks.filter(([start]) => start <= commitEpoch);
  let chosen = tasks[0]!;
  if (started.length > 0) {
    chosen = started[0]!;
    for (let i = 1; i < started.length; i += 1) {
      const candidate = started[i]!;
      if (candidate[0] > chosen[0]) chosen = candidate;
    }
  }
  const task = chosen[1];
  return {
    harness: strOrEmpty(task["harness"]),
    model: strOrEmpty(task["model"]),
    effort: strOrEmpty(task["effort"]),
    post_compaction: started.some(([, t]) => asInt(t["compactions"]) > 0),
  };
}

function indexTasksBySession(
  taskRows: readonly RawRecord[],
): Map<string, TimedTask[]> {
  const bySession = new Map<string, TimedTask[]>();
  for (const row of taskRows) {
    const sessionId = strOrEmpty(row["session_id"]);
    if (!sessionId) continue;
    let start: number;
    try {
      start = parseTimestampUtc(strOrEmpty(row["start_ts"]));
    } catch {
      continue;
    }
    const list = bySession.get(sessionId);
    if (list) list.push([start, row]);
    else bySession.set(sessionId, [[start, row]]);
  }
  for (const sessionTasks of bySession.values()) {
    sessionTasks.sort((a, b) => a[0] - b[0]);
  }
  return bySession;
}

export function attachTaskProvenance(
  symbolDeltas: readonly RawRecord[],
  taskRows: readonly RawRecord[],
): Record<string, unknown>[] {
  const bySession = indexTasksBySession(taskRows);
  const out: Record<string, unknown>[] = [];
  for (const delta of symbolDeltas) {
    const tasks = bySession.get(strOrEmpty(delta["session_id"]));
    if (!tasks || tasks.length === 0) {
      out.push({ ...delta });
      continue;
    }
    let commitEpoch: number;
    try {
      commitEpoch = parseTimestampUtc(strOrEmpty(delta["commit_ts"]));
    } catch {
      out.push({ ...delta });
      continue;
    }
    out.push({ ...delta, ...taskProvenance(tasks, commitEpoch) });
  }
  return out;
}

function isMeasuredTestDelta(delta: RawRecord): boolean {
  const changeType = delta["change_type"];
  if (changeType === null || changeType === undefined) return true;
  const beforeMissing =
    changeType !== "created" &&
    (delta["before"] === null || delta["before"] === undefined);
  const afterMissing =
    changeType !== "deleted" &&
    (delta["after"] === null || delta["after"] === undefined);
  return !(beforeMissing || afterMissing);
}

export function splitMeasuredTestDeltas(
  testDeltas: readonly RawRecord[],
): readonly [Record<string, unknown>[], Record<string, unknown>[]] {
  const measured: Record<string, unknown>[] = [];
  const unmeasured: Record<string, unknown>[] = [];
  for (const delta of testDeltas) {
    if (isMeasuredTestDelta(delta)) measured.push({ ...delta });
    else unmeasured.push({ ...delta });
  }
  return [measured, unmeasured];
}

function toEntityChanges(
  symbolDeltas: readonly RawRecord[],
): EntityChangeInput[] {
  return symbolDeltas.map((delta) => {
    const slocRaw = Object.hasOwn(delta, "delta_sloc")
      ? delta["delta_sloc"]
      : delta["sloc_delta"];
    const cogRaw = Object.hasOwn(delta, "delta_cognitive")
      ? delta["delta_cognitive"]
      : delta["cognitive_delta"];
    return {
      project_bucket: strOrDefault(delta["project_bucket"], ""),
      commit_sha: strOrDefault(delta["commit_sha"], ""),
      commit_ts: strOrDefault(delta["commit_ts"], ""),
      file_path: strOrDefault(delta["file_path"], ""),
      qualified_name: strOrDefault(delta["qualified_name"], ""),
      is_test_file: Boolean(delta["is_test_file"]),
      change_type: strOrDefault(delta["change_type"], "modified"),
      cognitive_delta: asInt(cogRaw),
      sloc_delta: asInt(slocRaw),
      session_id: strOrEmpty(delta["session_id"]),
      harness: strOrEmpty(delta["harness"]),
      model: strOrEmpty(delta["model"]),
      effort: strOrEmpty(delta["effort"]),
      post_compaction: Boolean(delta["post_compaction"]),
      commit_author_mode:
        strOrEmpty(delta["commit_author_mode"]) || "unmatched_commit",
    };
  });
}

function isPlainObject(val: unknown): val is RawRecord {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function toFollowupCommits(
  commits: readonly RawRecord[],
): GitFollowupCommitInput[] {
  const followups: GitFollowupCommitInput[] = [];
  for (const commit of commits) {
    const rawTouched = commit["touched_files"];
    const touched = Array.isArray(rawTouched)
      ? rawTouched.filter(Boolean).map(String)
      : [];
    const testFiles = touched.filter((p) => isTestFile(p));
    const rawChurn = commit["file_churn"];
    const fileChurn = isPlainObject(rawChurn) ? rawChurn : null;
    const fallbackChurn =
      touched.length === 1
        ? asInt(commit["lines_added"]) + asInt(commit["lines_removed"])
        : 0;
    for (const filePath of touched) {
      const churn =
        fileChurn !== null ? asInt(fileChurn[filePath], 0) : fallbackChurn;
      followups.push({
        project_bucket: strOrDefault(commit["project_bucket"], ""),
        commit_sha: strOrDefault(commit["commit_sha"], ""),
        commit_ts: strOrDefault(commit["commit_ts"], ""),
        file_path: filePath,
        commit_kind: strOrDefault(commit["commit_kind"], "regular"),
        is_revert: Boolean(commit["is_revert"]),
        is_fixup: Boolean(commit["is_fixup"]),
        churn_lines: churn,
        session_id: strOrEmpty(commit["session_id"]),
        touched_test_files: testFiles,
      });
    }
  }
  return followups;
}

function partitionRecordsByCoverage(
  records: readonly FaultLinkageRecord[],
  startEpoch: number | null,
  endEpoch: number | null,
  telemetryAvailable: boolean,
): {
  readonly coveredFlags: boolean[];
  readonly measured: FaultLinkageRecord[];
  readonly uncovered: FaultLinkageRecord[];
} {
  const coveredFlags: boolean[] = [];
  const measured: FaultLinkageRecord[] = [];
  const uncovered: FaultLinkageRecord[] = [];
  for (const rec of records) {
    const ts = parseTimestampUtc(rec.commit_ts);
    const covered =
      startEpoch !== null &&
      endEpoch !== null &&
      startEpoch <= ts &&
      ts <= endEpoch;
    coveredFlags.push(covered);
    if (covered || !telemetryAvailable) measured.push(rec);
    else uncovered.push(rec);
  }
  return { coveredFlags, measured, uncovered };
}

function rawRecordArray(val: unknown): readonly RawRecord[] {
  return Array.isArray(val) ? (val as readonly RawRecord[]) : [];
}

function resolveCoverageEpochs(
  coverageStart: string | null,
  coverageEnd: string | null,
): {
  readonly telemetryAvailable: boolean;
  readonly startEpoch: number | null;
  readonly endEpoch: number | null;
} {
  if (coverageStart === null || coverageEnd === null) {
    return { telemetryAvailable: false, startEpoch: null, endEpoch: null };
  }
  return {
    telemetryAvailable: true,
    startEpoch: parseTimestampUtc(coverageStart),
    endEpoch: parseTimestampUtc(coverageEnd),
  };
}

export function buildFaultLinkage(
  gitData: RawRecord,
  telemetryEvents: readonly RawRecord[],
  options: BuildFaultLinkageOptions,
): ExtractFaultLinkageBlock {
  const linkageRecords = linkFaults(
    toEntityChanges(rawRecordArray(gitData["symbol_deltas"])),
    telemetryEvents as readonly TelemetryFailureEventInput[],
    toFollowupCommits(rawRecordArray(gitData["commits"])),
  );
  const coverageStart = options.telemetryCoverageStart;
  const coverageEnd = options.telemetryCoverageEnd ?? null;
  const { telemetryAvailable, startEpoch, endEpoch } = resolveCoverageEpochs(
    coverageStart,
    coverageEnd,
  );
  const { coveredFlags, measured, uncovered } = partitionRecordsByCoverage(
    linkageRecords,
    startEpoch,
    endEpoch,
    telemetryAvailable,
  );
  const cutoffEpoch = parseTimestampUtc(options.observationCutoff);
  const measuredCutoff =
    endEpoch !== null
      ? formatTimestampUtc(Math.min(cutoffEpoch, endEpoch))
      : options.observationCutoff;
  const summary: ExtractFaultLinkageSummary = {
    ...summarizeFaultLinkage(measured, {
      observationCutoff: measuredCutoff,
      telemetryMeasured: telemetryAvailable,
    }),
    fault_evidence: telemetryAvailable ? "telemetry_and_git" : "git_only",
    telemetry_uncovered_entities: uncovered.length,
    telemetry_uncovered: summarizeFaultLinkage(uncovered, {
      observationCutoff: options.observationCutoff,
      telemetryMeasured: false,
    }),
  };
  return {
    observation_cutoff: options.observationCutoff,
    telemetry_coverage_start: telemetryAvailable ? coverageStart : null,
    telemetry_coverage_end: telemetryAvailable ? coverageEnd : null,
    summary,
    records: linkageRecords.map((rec, idx) => ({
      ...faultLinkageRecordToDict(rec),
      telemetry_covered: coveredFlags[idx]!,
    })),
  };
}
