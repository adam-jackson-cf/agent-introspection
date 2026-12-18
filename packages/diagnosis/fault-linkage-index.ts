/**
 * Indexed forward-interval lookup structures for AE-16 fault linkage.
 */

import {
  compareCodePoints,
  parseTimestampUtc,
  tupleKey,
  type FailureEventKind,
  type IndexedBucket,
} from "./fault-linkage-time";
export {
  bisectRight,
  sliceForward,
  type IndexedBucket,
} from "./fault-linkage-time";
import {
  entityChangeChurnLines,
  type EntityChange,
  type GitFollowupCommit,
  type TelemetryFailureEvent,
} from "./fault-linkage-types";

export interface TimedTelemetry {
  readonly ts_epoch: number;
  readonly event_kind: FailureEventKind;
  readonly session_id: string;
  readonly qualified_name: string;
}

export interface MergedCommitFile {
  readonly commit_sha: string;
  readonly ts_epoch: number;
  readonly is_revert_or_fixup: boolean;
  readonly churn_lines: number;
  readonly session_id: string;
  readonly touched_test_files: ReadonlySet<string>;
  readonly target_symbols: ReadonlySet<string> | null;
}

export interface TimedSymbolChange {
  readonly ts_epoch: number;
  readonly commit_sha: string;
  readonly cognitive_delta: number;
}

export interface TimedTestTouch {
  readonly ts_epoch: number;
  readonly commit_sha: string;
  readonly test_file: string;
}

export interface LinkageIndexes {
  readonly telemetryByFile: ReadonlyMap<string, IndexedBucket<TimedTelemetry>>;
  readonly commitsByFile: ReadonlyMap<string, IndexedBucket<MergedCommitFile>>;
  readonly symbolsByKey: ReadonlyMap<string, IndexedBucket<TimedSymbolChange>>;
  readonly testsBySession: ReadonlyMap<string, IndexedBucket<TimedTestTouch>>;
}

interface EntityCommitAgg {
  readonly bucket: string;
  readonly filePath: string;
  readonly sha: string;
  readonly epoch: number;
  churn: number;
  sessionId: string;
}

interface MergedCommitEntry {
  readonly bucket: string;
  readonly filePath: string;
  readonly record: MergedCommitFile;
}

function pushGrouped<T>(map: Map<string, T[]>, key: string, item: T): void {
  const existing = map.get(key);
  if (existing !== undefined) existing.push(item);
  else map.set(key, [item]);
}

function sortAndIndex<T extends { readonly ts_epoch: number }>(
  grouped: ReadonlyMap<string, readonly T[]>,
  compare: (a: T, b: T) => number,
): Map<string, IndexedBucket<T>> {
  const indexed = new Map<string, IndexedBucket<T>>();
  for (const [key, items] of grouped.entries()) {
    const sorted = [...items].sort(compare);
    indexed.set(key, { epochs: sorted.map((e) => e.ts_epoch), items: sorted });
  }
  return indexed;
}

function cmpEpochSha(
  a: { readonly ts_epoch: number; readonly commit_sha: string },
  b: { readonly ts_epoch: number; readonly commit_sha: string },
): number {
  return (
    a.ts_epoch - b.ts_epoch || compareCodePoints(a.commit_sha, b.commit_sha)
  );
}

function mergeTargetSymbols(
  existing: ReadonlySet<string> | null,
  incoming: ReadonlySet<string>,
): ReadonlySet<string> {
  if (existing === null) return incoming;
  if (existing.size > 0 && incoming.size > 0)
    return new Set([...existing, ...incoming]);
  return new Set<string>();
}

function indexTelemetry(
  events: readonly TelemetryFailureEvent[],
): Map<string, IndexedBucket<TimedTelemetry>> {
  const grouped = new Map<string, TimedTelemetry[]>();
  for (const event of events) {
    pushGrouped(grouped, tupleKey(event.project_bucket, event.file_path), {
      ts_epoch: parseTimestampUtc(event.ts),
      event_kind: event.event_kind,
      session_id: event.session_id,
      qualified_name: event.qualified_name,
    });
  }
  return sortAndIndex(grouped, (a, b) => a.ts_epoch - b.ts_epoch);
}

function addTestToMap(
  map: Map<string, Set<string>>,
  bucket: string,
  sha: string,
  filePath: string,
): void {
  const key = tupleKey(bucket, sha);
  const existing = map.get(key);
  if (existing !== undefined) existing.add(filePath);
  else map.set(key, new Set([filePath]));
}

function collectCommitTests(
  entities: readonly EntityChange[],
  commits: readonly GitFollowupCommit[],
): Map<string, Set<string>> {
  const testsByCommit = new Map<string, Set<string>>();
  for (const e of entities) {
    if (e.is_test_file && e.commit_sha) {
      addTestToMap(testsByCommit, e.project_bucket, e.commit_sha, e.file_path);
    }
  }
  for (const c of commits) {
    if (!c.commit_sha) continue;
    for (const tf of c.touched_test_files) {
      addTestToMap(testsByCommit, c.project_bucket, c.commit_sha, tf);
    }
  }
  return testsByCommit;
}

function aggregateEntityCommits(
  entities: readonly EntityChange[],
): Map<string, EntityCommitAgg> {
  const entityAgg = new Map<string, EntityCommitAgg>();
  for (const e of entities) {
    const key = tupleKey(e.project_bucket, e.file_path, e.commit_sha);
    let agg = entityAgg.get(key);
    if (agg === undefined) {
      agg = {
        bucket: e.project_bucket,
        filePath: e.file_path,
        sha: e.commit_sha,
        epoch: parseTimestampUtc(e.commit_ts),
        churn: 0,
        sessionId: e.session_id,
      };
      entityAgg.set(key, agg);
    }
    agg.churn += entityChangeChurnLines(e);
    if (!agg.sessionId && e.session_id) agg.sessionId = e.session_id;
  }
  return entityAgg;
}

function mergeFollowupIntoMap(
  merged: Map<string, MergedCommitEntry>,
  commit: GitFollowupCommit,
  testsByCommit: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const {
    project_bucket: bucket,
    file_path: filePath,
    commit_sha: sha,
  } = commit;
  const key = tupleKey(bucket, filePath, sha);
  const tests = new Set(testsByCommit.get(tupleKey(bucket, sha)) ?? []);
  const targets = commit.qualified_name
    ? new Set([commit.qualified_name])
    : new Set<string>();
  const prev = merged.get(key)?.record;
  const record: MergedCommitFile =
    prev === undefined
      ? {
          commit_sha: sha,
          ts_epoch: parseTimestampUtc(commit.commit_ts),
          is_revert_or_fixup: commit.is_revert_or_fixup,
          churn_lines: commit.churn_lines,
          session_id: commit.session_id,
          touched_test_files: tests,
          target_symbols: targets,
        }
      : {
          commit_sha: sha,
          ts_epoch: prev.ts_epoch,
          is_revert_or_fixup:
            prev.is_revert_or_fixup || commit.is_revert_or_fixup,
          churn_lines:
            commit.churn_lines > 0 ? commit.churn_lines : prev.churn_lines,
          session_id: prev.session_id || commit.session_id,
          touched_test_files: new Set([...prev.touched_test_files, ...tests]),
          target_symbols: mergeTargetSymbols(prev.target_symbols, targets),
        };
  merged.set(key, { bucket, filePath, record });
}

function indexCommitsByFile(
  entities: readonly EntityChange[],
  commits: readonly GitFollowupCommit[],
  testsByCommit: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, IndexedBucket<MergedCommitFile>> {
  const merged = new Map<string, MergedCommitEntry>();
  for (const [key, agg] of aggregateEntityCommits(entities).entries()) {
    const tests = new Set(
      testsByCommit.get(tupleKey(agg.bucket, agg.sha)) ?? [],
    );
    merged.set(key, {
      bucket: agg.bucket,
      filePath: agg.filePath,
      record: {
        commit_sha: agg.sha,
        ts_epoch: agg.epoch,
        is_revert_or_fixup: false,
        churn_lines: agg.churn,
        session_id: agg.sessionId,
        touched_test_files: tests,
        target_symbols: null,
      },
    });
  }
  for (const commit of commits)
    mergeFollowupIntoMap(merged, commit, testsByCommit);
  const byFile = new Map<string, MergedCommitFile[]>();
  for (const entry of merged.values()) {
    pushGrouped(byFile, tupleKey(entry.bucket, entry.filePath), entry.record);
  }
  return sortAndIndex(byFile, cmpEpochSha);
}

function indexSymbols(
  entities: readonly EntityChange[],
): Map<string, IndexedBucket<TimedSymbolChange>> {
  const grouped = new Map<string, TimedSymbolChange[]>();
  for (const entity of entities) {
    const key = tupleKey(
      entity.project_bucket,
      entity.file_path,
      entity.qualified_name,
    );
    pushGrouped(grouped, key, {
      ts_epoch: parseTimestampUtc(entity.commit_ts),
      commit_sha: entity.commit_sha,
      cognitive_delta: entity.cognitive_delta,
    });
  }
  return sortAndIndex(grouped, cmpEpochSha);
}

function indexTestsBySession(
  entities: readonly EntityChange[],
  commits: readonly GitFollowupCommit[],
): Map<string, IndexedBucket<TimedTestTouch>> {
  const grouped = new Map<string, TimedTestTouch[]>();
  for (const entity of entities) {
    if (entity.is_test_file && entity.session_id) {
      pushGrouped(grouped, tupleKey(entity.project_bucket, entity.session_id), {
        ts_epoch: parseTimestampUtc(entity.commit_ts),
        commit_sha: entity.commit_sha,
        test_file: entity.file_path,
      });
    }
  }
  for (const commit of commits) {
    if (!commit.session_id) continue;
    const epoch = parseTimestampUtc(commit.commit_ts);
    for (const testFile of commit.touched_test_files) {
      pushGrouped(grouped, tupleKey(commit.project_bucket, commit.session_id), {
        ts_epoch: epoch,
        commit_sha: commit.commit_sha,
        test_file: testFile,
      });
    }
  }
  return sortAndIndex(
    grouped,
    (a, b) => cmpEpochSha(a, b) || compareCodePoints(a.test_file, b.test_file),
  );
}

export function buildLinkageIndexes(
  entities: readonly EntityChange[],
  telemetry: readonly TelemetryFailureEvent[],
  commits: readonly GitFollowupCommit[],
): LinkageIndexes {
  const testsByCommit = collectCommitTests(entities, commits);
  return {
    telemetryByFile: indexTelemetry(telemetry),
    commitsByFile: indexCommitsByFile(entities, commits, testsByCommit),
    symbolsByKey: indexSymbols(entities),
    testsBySession: indexTestsBySession(entities, commits),
  };
}
