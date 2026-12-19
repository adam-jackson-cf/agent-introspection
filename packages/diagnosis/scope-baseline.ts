/**
 * AE-18 repository baseline snapshot and gate changepoint timeline extraction.
 *
 * Parity port of `src/agent_introspection/diagnosis/scope_baseline.py`.
 */

import { basename } from "node:path";
import { splitLines } from "./ast-metrics-types";
import {
  canonicalizeIsoBound,
  resolveRealPath,
  resolveTimeBounds,
} from "./extract-bridges-paths";
import { compareCodePoints } from "./fault-linkage-time";
import { runGit } from "./git-extract-git";
import {
  GATE_NAMES,
  buildBaselineSnapshot,
  classifyChangepointPath,
  gateChangepointToDict,
  parseLsTreeLines,
  repoBaselineSnapshotToDict,
  type CommitRecord,
  type GateChangepoint,
  type GateName,
  type RepoBaselineSnapshot,
} from "./scope-baseline-classify";
import { roundHalfEven } from "./sql";

export {
  GATE_NAMES,
  buildBaselineSnapshot,
  classifyChangepointPath,
  gateChangepointToDict,
  parseLsTreeLines,
  repoBaselineSnapshotToDict,
  type CommitRecord,
  type GateChangepoint,
  type GateName,
  type RepoBaselineSnapshot,
};

const COMMIT_MARKER = "@@AE18_COMMIT@@";

export interface ExtractAe18BaselineOptions {
  readonly commitTs?: string | undefined;
  readonly projectBucket?: string | undefined;
}

export interface ExtractAe18TimelineOptions {
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly maxCheckpoints?: number | undefined;
  readonly projectBucket?: string | undefined;
}

function resolveCommitMeta(
  repoPath: string,
  commitSha: string,
  commitTs: string,
): readonly [string, string] {
  if (commitSha !== "HEAD" && commitTs) {
    return [commitSha, commitTs];
  }
  const result = runGit(repoPath, [
    "show",
    "-s",
    "--format=%H\t%cI",
    commitSha,
  ]);
  if (result.returncode !== 0) {
    throw new Error(
      `git show failed for ${repoPath}@${commitSha}: ${result.stderr.trim()}`,
    );
  }
  const line = splitLines(result.stdout.trim())[0] ?? "";
  const tabIdx = line.indexOf("\t");
  const resolvedSha = tabIdx >= 0 ? line.slice(0, tabIdx) : line;
  const resolvedTs = tabIdx >= 0 ? line.slice(tabIdx + 1) : "";
  return [resolvedSha, commitTs || resolvedTs];
}

export function extractAe18Baseline(
  repoPath: string,
  commitSha = "HEAD",
  options: ExtractAe18BaselineOptions = {},
): RepoBaselineSnapshot {
  const [resolvedSha, resolvedTs] = resolveCommitMeta(
    repoPath,
    commitSha,
    options.commitTs ?? "",
  );
  const result = runGit(repoPath, ["ls-tree", "-r", "-l", resolvedSha]);
  if (result.returncode !== 0) {
    throw new Error(
      `git ls-tree failed for ${repoPath}@${resolvedSha}: ${result.stderr.trim()}`,
    );
  }
  const bucket = options.projectBucket || basename(resolveRealPath(repoPath));
  const entries = parseLsTreeLines(result.stdout);
  return buildBaselineSnapshot(bucket, resolvedSha, resolvedTs, entries);
}

function splitLimit2(text: string, sep: string): [string, string, string] {
  const first = text.indexOf(sep);
  if (first < 0) return [text, "", ""];
  const second = text.indexOf(sep, first + sep.length);
  if (second < 0)
    return [text.slice(0, first), text.slice(first + sep.length), ""];
  return [
    text.slice(0, first),
    text.slice(first + sep.length, second),
    text.slice(second + sep.length),
  ];
}

export function parseGitLogRecords(output: string): CommitRecord[] {
  const records: CommitRecord[] = [];
  let currentMeta: readonly [string, string, string] | null = null;
  let currentPaths: string[] = [];
  const flush = (): void => {
    if (currentMeta === null) return;
    records.push({
      commit_sha: currentMeta[0],
      commit_ts: currentMeta[1],
      subject: currentMeta[2],
      paths: Array.from(new Set(currentPaths)).sort(compareCodePoints),
    });
  };
  for (const rawLine of splitLines(output)) {
    if (rawLine.startsWith(COMMIT_MARKER)) {
      flush();
      const payload = rawLine.slice(COMMIT_MARKER.length);
      currentMeta = splitLimit2(payload, "\t");
      currentPaths = [];
    } else if (currentMeta !== null && rawLine.trim()) {
      currentPaths.push(rawLine.trim());
    }
  }
  flush();
  return records;
}

export function sampleCheckpoints(
  records: readonly CommitRecord[],
  maxCheckpoints: number,
): CommitRecord[] {
  if (maxCheckpoints <= 0 || records.length === 0) return [];
  if (records.length <= maxCheckpoints) return [...records];
  if (maxCheckpoints === 1) return [records[records.length - 1]!];
  const byDay = new Map<string, CommitRecord>();
  for (const record of records) {
    const dayKey =
      record.commit_ts.length >= 10
        ? record.commit_ts.slice(0, 10)
        : record.commit_sha;
    byDay.set(dayKey, record);
  }
  const daily = Array.from(byDay.values());
  if (daily.length <= maxCheckpoints) return daily;
  const lastIndex = daily.length - 1;
  const indexSet = new Set<number>();
  for (let step = 0; step < maxCheckpoints; step += 1) {
    indexSet.add(roundHalfEven((step * lastIndex) / (maxCheckpoints - 1), 0));
  }
  const indices = [...indexSet].sort((a, b) => a - b);
  return indices.map((idx) => daily[idx]!);
}

export function extractChangepoints(
  records: readonly CommitRecord[],
): GateChangepoint[] {
  const changepoints: GateChangepoint[] = [];
  for (const record of records) {
    const matchedPaths: string[] = [];
    const categories = new Set<string>();
    for (const path of record.paths) {
      const pathCategories = classifyChangepointPath(path);
      if (pathCategories.length > 0) {
        matchedPaths.push(path);
        for (const cat of pathCategories) categories.add(cat);
      }
    }
    if (matchedPaths.length > 0) {
      changepoints.push({
        commit_sha: record.commit_sha,
        commit_ts: record.commit_ts,
        subject: record.subject,
        paths: Array.from(new Set(matchedPaths)).sort(compareCodePoints),
        categories: [...categories].sort(compareCodePoints),
      });
    }
  }
  return changepoints;
}

export function baselineBefore(
  repoPath: string,
  until: string | null | undefined,
): CommitRecord[] {
  const args = ["log", "-1", "--first-parent", "--format=%H%x09%cI"];
  if (until) {
    const canonUntil = canonicalizeIsoBound(until, {
      endOfDay: true,
      fieldName: "until",
    });
    args.push(`--until=${canonUntil}`);
  }
  const result = runGit(repoPath, args);
  const trimmed = result.stdout.trim();
  const tabIdx = trimmed.indexOf("\t");
  const sha = tabIdx >= 0 ? trimmed.slice(0, tabIdx) : trimmed;
  const ts = tabIdx >= 0 ? trimmed.slice(tabIdx + 1) : "";
  if (result.returncode !== 0 || !sha) return [];
  return [{ commit_sha: sha, commit_ts: ts, subject: "", paths: [] }];
}

function runTimelineLog(
  repoPath: string,
  canonSince: string | null,
  canonUntil: string | null,
): string | null {
  const args = [
    "log",
    "--first-parent",
    "-m",
    "--reverse",
    "--name-only",
    `--format=${COMMIT_MARKER}%H%x09%cI%x09%s`,
  ];
  if (canonSince) args.push(`--since=${canonSince}`);
  if (canonUntil) args.push(`--until=${canonUntil}`);
  const result = runGit(repoPath, args);
  if (result.returncode !== 0) {
    if (result.stderr.includes("does not have any commits yet")) return null;
    throw new Error(`git log failed for ${repoPath}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

export function extractAe18Timeline(
  repoPath: string,
  options: ExtractAe18TimelineOptions = {},
): readonly [RepoBaselineSnapshot[], GateChangepoint[]] {
  const [canonSince, canonUntil] = resolveTimeBounds(
    options.since || null,
    options.until || null,
  );
  const stdout = runTimelineLog(repoPath, canonSince, canonUntil);
  if (stdout === null) return [[], []];
  const records = parseGitLogRecords(stdout);
  const bucket = options.projectBucket || basename(resolveRealPath(repoPath));
  const maxCheckpoints = options.maxCheckpoints ?? 30;
  const checkpoints =
    records.length > 0
      ? sampleCheckpoints(records, maxCheckpoints)
      : baselineBefore(repoPath, canonUntil);
  const snapshots = checkpoints.map((record) =>
    extractAe18Baseline(repoPath, record.commit_sha, {
      commitTs: record.commit_ts,
      projectBucket: bucket,
    }),
  );
  return [snapshots, extractChangepoints(records)];
}
