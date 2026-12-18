/**
 * Stage 1 external anchor extraction: git/AST, AE-18, AE-16 fault linkage, and bridges.
 *
 * Parity port of `src/agent_introspection/diagnosis/extract.py`.
 */

import { statSync } from "node:fs";
import { DATABASE, type SqlRunner } from "../facts/store";
import type { CommandRunner } from "./bridges";
import {
  attachTaskProvenance,
  buildFaultLinkage,
  normalizeExtractTelemetry,
  repoPathPrefixes,
  resolveObservationCutoff,
  resolveRealPath,
  resolveTimeBounds,
  runExtractBridges,
  splitMeasuredTestDeltas,
  validateIsoTimestamp,
  type ExtractBridgeConfig,
  type ExtractBridgesOutput,
  type ExtractFaultLinkageBlock,
  type RawRecord,
} from "./extract-bridges";
import {
  STALE_CAPTURE_SECONDS,
  fetchExtractClickhouse,
  resolveTelemetryCoverage,
  type ExtractCaveat,
} from "./extract-clickhouse";
import {
  buildJevCandidates,
  extractCommentCandidatesFromDiff,
  type JevCandidatesMap,
} from "./extract-jev";
import {
  defaultProjectBucket,
  expandHomePath,
  formatAe18Block,
  resolveExtractDeps,
  sanitizeText,
  scopeStudy,
  type ExtractAe18Block,
  type ExtractDeps,
} from "./extract-sources";
import {
  extractRepoCommits,
  type CommitRecordRow,
  type GitExtractResult,
} from "./git-extract";
import { validatePositive } from "./sql";

export {
  buildJevCandidates,
  extractCommentCandidatesFromDiff,
  scopeStudy,
  type ExtractAe18Block,
  type ExtractCaveat,
  type ExtractDeps,
  type JevCandidatesMap,
};

export interface ExtractGitBlock {
  readonly commit_count: number;
  readonly cochange_edges: number;
  readonly commits: CommitRecordRow[];
  readonly symbol_deltas: Record<string, unknown>[];
  readonly test_deltas: Record<string, unknown>[];
}

export interface ExtractResult {
  readonly schema_version: "1.0";
  readonly project_bucket: string;
  readonly repo_path: string;
  readonly window: {
    readonly since: string | null;
    readonly until: string | null;
    readonly max_commits: number;
  };
  readonly clickhouse_enriched: boolean;
  readonly session_windows_matched: number;
  readonly ae18: ExtractAe18Block;
  readonly git: ExtractGitBlock;
  readonly fault_linkage: ExtractFaultLinkageBlock;
  readonly bridges: ExtractBridgesOutput;
  readonly jev_candidates: JevCandidatesMap;
  readonly caveats: ExtractCaveat[];
}

export interface ExtractOptions {
  readonly bucket?: string | undefined;
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly maxCommits?: number | undefined;
  readonly run?: SqlRunner | null | undefined;
  readonly database?: string | undefined;
  readonly agentRailsLogs?: readonly string[] | undefined;
  readonly jevAuditDir?: string | null | undefined;
  readonly sessionJsonls?: readonly string[] | undefined;
  readonly sessionHarness?: string | undefined;
  readonly includeGh?: boolean | undefined;
  readonly ghRepo?: string | null | undefined;
  readonly ghRunner?: CommandRunner | null | undefined;
  readonly deps?: ExtractDeps | null | undefined;
}

function measuredGitData(
  gitData: GitExtractResult,
  taskRows: readonly RawRecord[],
  caveats: ExtractCaveat[],
): Record<string, unknown> {
  const [testDeltas, unmeasuredTests] = splitMeasuredTestDeltas(
    gitData.test_deltas as unknown as readonly RawRecord[],
  );
  if (unmeasuredTests.length > 0) {
    caveats.push({
      code: "unmeasured_test_revisions",
      message:
        `${unmeasuredTests.length} test-file revision(s) could not be parsed or measured; ` +
        "their test-quality deltas were dropped.",
    });
  }
  return {
    ...gitData,
    symbol_deltas: attachTaskProvenance(
      gitData.symbol_deltas as unknown as readonly RawRecord[],
      taskRows,
    ),
    test_deltas: testDeltas,
  };
}

function buildFaultLinkageBlock(
  gitData: RawRecord,
  telemetryEvents: readonly RawRecord[],
  options: {
    readonly observationCutoff: string;
    readonly coverageWindow: readonly [string | null, string | null];
    readonly caveats: ExtractCaveat[];
  },
): ExtractFaultLinkageBlock {
  const [coverageStart, coverageEnd] = options.coverageWindow;
  const block = buildFaultLinkage(gitData, telemetryEvents, {
    observationCutoff: options.observationCutoff,
    telemetryCoverageStart: coverageStart,
    telemetryCoverageEnd: coverageEnd,
  });
  if (coverageStart !== null && coverageEnd !== null) {
    const uncovered = block.records.filter((rec) => !rec.telemetry_covered);
    if (uncovered.length > 0) {
      const uncoveredCommits = new Set(uncovered.map((rec) => rec.commit_sha))
        .size;
      options.caveats.push({
        code: "telemetry_coverage_gap",
        message:
          `${uncovered.length} linked entit(ies) from ${uncoveredCommits} commit(s) ` +
          `fall outside retained telemetry (${coverageStart} to ${coverageEnd}); ` +
          "their telemetry fault counts are unmeasured.",
      });
    }
    const cutoffEpoch = validateIsoTimestamp(options.observationCutoff);
    const endEpoch = validateIsoTimestamp(coverageEnd);
    if (cutoffEpoch - endEpoch > STALE_CAPTURE_SECONDS) {
      options.caveats.push({
        code: "telemetry_capture_stale",
        message:
          `Captured telemetry ends at ${coverageEnd}, more than 24h before ` +
          `observation cutoff ${options.observationCutoff}; measured fault windows are ` +
          `clamped to ${coverageEnd}.`,
      });
    }
  }
  return block;
}

function isDirSafe(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function buildBridgeConfig(
  projectBucket: string,
  canonSince: string | null,
  canonUntil: string | null,
  options: ExtractOptions,
): ExtractBridgeConfig {
  return {
    project_bucket: projectBucket,
    since: canonSince,
    until: canonUntil,
    agent_rails_logs: options.agentRailsLogs ?? [],
    jev_audit_dir: options.jevAuditDir ?? null,
    session_jsonls: options.sessionJsonls ?? [],
    session_harness: options.sessionHarness ?? "claude-code",
    include_gh: options.includeGh ?? false,
    gh_repo: options.ghRepo ?? null,
    gh_runner: options.ghRunner ?? null,
  };
}

function resolveRepoAndBucket(
  repo: string,
  bucketOpt: string | undefined,
  homeDir: string | null,
): readonly [string, string, string] {
  const expandedRepo = expandHomePath(repo);
  const resolvedRepo = resolveRealPath(expandedRepo);
  if (!isDirSafe(resolvedRepo)) {
    throw new RangeError(
      `repository directory does not exist: ${sanitizeText(resolvedRepo)}`,
    );
  }
  const projectBucket =
    (bucketOpt ?? "").trim() || defaultProjectBucket(resolvedRepo, homeDir);
  return [expandedRepo, resolvedRepo, projectBucket];
}

/** Stage 1 external anchor extraction: git/AST/AE-18/AE-16 plus P5-safe external bridges. */
export async function extract(
  repo: string,
  options: ExtractOptions = {},
): Promise<ExtractResult> {
  const maxCommits = validatePositive("max_commits", options.maxCommits ?? 200);
  const resolvedDeps = resolveExtractDeps(options.deps);
  const nowEpoch = resolvedDeps.nowFn
    ? resolvedDeps.nowFn()
    : Date.now() / 1000;
  const [canonSince, canonUntil] = resolveTimeBounds(
    options.since ?? null,
    options.until ?? null,
  );
  const observationCutoff = resolveObservationCutoff(canonUntil, { nowEpoch });
  const [expandedRepo, resolvedRepo, projectBucket] = resolveRepoAndBucket(
    repo,
    options.bucket,
    resolvedDeps.homeDir,
  );
  const database = options.database ?? DATABASE;
  const run = options.run ?? null;
  const chData = await fetchExtractClickhouse(
    run,
    projectBucket,
    canonSince,
    canonUntil,
    database,
  );
  const caveats = [...chData.caveats];
  const coverageWindow = await resolveTelemetryCoverage(run, database, {
    chEnriched: chData.chEnriched,
    nowEpoch,
    caveats,
  });
  const [sessionWindows, telemetryEvents] = normalizeExtractTelemetry(
    chData.sessionWindows,
    chData.telemetryEvents,
    repoPathPrefixes(resolvedRepo, expandedRepo, {
      homeDir: resolvedDeps.homeDir,
    }),
  );
  const rawGit = resolvedDeps.gitExtractor(resolvedRepo, projectBucket, {
    since: canonSince,
    until: canonUntil,
    sessionWindows,
    maxCommits,
  });
  const gitData = measuredGitData(rawGit, chData.taskRows, caveats);
  const [baselineHistory, changepoints] = resolvedDeps.ae18Extractor(
    resolvedRepo,
    { since: canonSince, until: canonUntil, projectBucket },
  );
  const ae18Block = formatAe18Block(baselineHistory, changepoints);
  return {
    schema_version: "1.0",
    project_bucket: projectBucket,
    repo_path: sanitizeText(resolvedRepo),
    window: { since: canonSince, until: canonUntil, max_commits: maxCommits },
    clickhouse_enriched: chData.chEnriched,
    session_windows_matched: sessionWindows.length,
    ae18: ae18Block,
    git: {
      commit_count: rawGit.commit_count,
      cochange_edges: rawGit.cochange_edges,
      commits: rawGit.commits,
      symbol_deltas: gitData["symbol_deltas"] as Record<string, unknown>[],
      test_deltas: gitData["test_deltas"] as Record<string, unknown>[],
    },
    fault_linkage: buildFaultLinkageBlock(gitData, telemetryEvents, {
      observationCutoff,
      coverageWindow,
      caveats,
    }),
    bridges: runExtractBridges(
      buildBridgeConfig(projectBucket, canonSince, canonUntil, options),
    ),
    jev_candidates: buildJevCandidates(
      resolvedRepo,
      gitData,
      ae18Block as unknown as RawRecord,
      { allowGitSubprocess: resolvedDeps.gitExtractor === extractRepoCommits },
    ),
    caveats,
  };
}
