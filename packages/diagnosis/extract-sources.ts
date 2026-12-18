/**
 * Stage 0 scoping entry point and injectable Stage 1 source dependencies.
 *
 * Parity port of `src/agent_introspection/diagnosis/extract_sources.py`.
 */

import { homedir } from "node:os";
import { basename, isAbsolute, relative } from "node:path";
import { canonRepoToken, normalizePath } from "../facts/project-buckets";
import type { SqlRunner } from "../facts/store";
import { resolveRealPath, toPosixPath } from "./extract-bridges-paths";
import {
  extractRepoCommits,
  type ExtractRepoCommitsOptions,
  type GitExtractResult,
} from "./git-extract";
import { sanitizeText as jevSanitizeText } from "./jev-actions";
import {
  buildStudyManifest,
  expandHomePath,
  extractAe18Timeline,
  gateChangepointToDict,
  repoBaselineSnapshotToDict,
  studyManifestToDict,
  type BucketScopeEntry,
  type BuildStudyManifestOptions,
  type ExtractAe18TimelineOptions,
  type GateChangepoint,
  type RepoBaselineSnapshot,
} from "./scope";

export { expandHomePath };

export type GitExtractorFn = (
  repoPath: string,
  projectBucket: string,
  options?: ExtractRepoCommitsOptions,
) => GitExtractResult;

export type Ae18ExtractorFn = (
  repoPath: string,
  options?: ExtractAe18TimelineOptions,
) => readonly [readonly RepoBaselineSnapshot[], readonly GateChangepoint[]];

export interface ExtractDeps {
  readonly gitExtractor?: GitExtractorFn | undefined;
  readonly ae18Extractor?: Ae18ExtractorFn | undefined;
  readonly homeDir?: string | null | undefined;
  readonly nowFn?: (() => number) | null | undefined;
}

export interface ResolvedExtractDeps {
  readonly gitExtractor: GitExtractorFn;
  readonly ae18Extractor: Ae18ExtractorFn;
  readonly homeDir: string | null;
  readonly nowFn: (() => number) | null;
}

export function resolveExtractDeps(
  deps?: ExtractDeps | null,
): ResolvedExtractDeps {
  return {
    gitExtractor: deps?.gitExtractor ?? extractRepoCommits,
    ae18Extractor: deps?.ae18Extractor ?? extractAe18Timeline,
    homeDir: deps?.homeDir ?? null,
    nowFn: deps?.nowFn ?? null,
  };
}

export function sanitizeText(text: string): string {
  return jevSanitizeText(text);
}

export interface ExtractAe18Block {
  readonly latest_baseline: RepoBaselineSnapshot | null;
  readonly baseline_history: RepoBaselineSnapshot[];
  readonly changepoints: {
    readonly commit_sha: string;
    readonly commit_ts: string;
    readonly subject: string;
    readonly paths: string[];
    readonly categories: string[];
  }[];
}

export function formatAe18Block(
  baselineHistory: readonly RepoBaselineSnapshot[],
  changepoints: readonly GateChangepoint[],
): ExtractAe18Block {
  const latest =
    baselineHistory.length > 0
      ? repoBaselineSnapshotToDict(baselineHistory[baselineHistory.length - 1]!)
      : null;
  return {
    latest_baseline: latest,
    baseline_history: baselineHistory.map(repoBaselineSnapshotToDict),
    changepoints: changepoints.map((cp) => ({
      ...gateChangepointToDict(cp),
      subject: sanitizeText(cp.subject),
    })),
  };
}

export function defaultProjectBucket(
  repo: string,
  homeDir: string | null,
): string {
  const home = resolveRealPath(expandHomePath(homeDir ?? homedir()));
  const rel = relative(home, repo);
  const underHome = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  const raw = underHome
    ? `~/${rel === "" ? "." : toPosixPath(rel)}`
    : toPosixPath(repo);
  const normalized = normalizePath(raw);
  if (normalized !== null && normalized[1] !== "scratch_tmp") {
    return normalized[0];
  }
  return canonRepoToken(basename(repo));
}

export interface SanitizedStudyManifest {
  readonly manifest_version: number;
  readonly generated_at: string;
  readonly date_range: [string, string];
  readonly primary_window: string;
  readonly sensitivity_window: string;
  readonly buckets: BucketScopeEntry[];
}

function sanitizeScopeManifest(
  manifestDict: SanitizedStudyManifest,
): SanitizedStudyManifest {
  const bucketsOut: BucketScopeEntry[] = manifestDict.buckets.map((bucket) => ({
    ...bucket,
    local_path:
      typeof bucket.local_path === "string"
        ? sanitizeText(bucket.local_path)
        : bucket.local_path,
    changepoints: bucket.changepoints.map((cp) => ({
      ...cp,
      subject: sanitizeText(cp.subject),
    })),
  }));
  return { ...manifestDict, buckets: bucketsOut };
}

/** Stage 0 scoping: inventory project buckets, assign tiers, and extract AE-18 baselines. */
export async function scopeStudy(
  run: SqlRunner,
  options: BuildStudyManifestOptions = {},
): Promise<SanitizedStudyManifest> {
  const manifest = await buildStudyManifest(run, options);
  return sanitizeScopeManifest(studyManifestToDict(manifest));
}
