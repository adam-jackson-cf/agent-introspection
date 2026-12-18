/**
 * Git commit, diff, comment-taxonomy, co-change, and AST-delta extraction.
 *
 * Parity port of `src/agent_introspection/diagnosis/git_extract.py`.
 */

import { normalize } from "node:path";
import type { RawRecord } from "./extract-bridges-paths";
import {
  COCHANGE_MIN_CONFIDENCE,
  COCHANGE_MIN_SUPPORT,
  COCHANGE_WINDOW_DAYS,
  COCHANGE_WINDOW_SECONDS,
  MAX_COCHANGE_FILES_PER_COMMIT,
  CochangeWindow,
  detectForgottenSiblings,
  fetchCochangeHistory,
  parseCochangeHeader,
  parseCochangeLog,
  type CochangeCommit,
  type CochangeGraph,
  type ForgottenSibling,
} from "./git-cochange";
import {
  COMMENT_SUBTYPES,
  classifyComments,
  classifyCommitKind,
  extractCommentText,
  type CommentSubtype,
  type CommitKind,
} from "./git-extract-comments";
import {
  aggregateDiffStats,
  extractFileAstDeltas,
  type CommitMeta,
  type CommitRecordRow,
  type CommitSymbolDeltaRow,
  type CommitTestDeltaRow,
} from "./git-extract-deltas";
import {
  commitDiffLines,
  commitFileStatuses,
  listCommitHeaders,
  parseUnifiedDiff,
  readBlobText,
  runGit,
  type CommitHeader,
  type FileDiffLines,
  type GitCommandResult,
} from "./git-extract-git";
import {
  matchCommitToSession,
  normalizeGitPath,
  type CommitAuthorMode,
} from "./git-extract-session";

export {
  COCHANGE_MIN_CONFIDENCE,
  COCHANGE_MIN_SUPPORT,
  COCHANGE_WINDOW_DAYS,
  COCHANGE_WINDOW_SECONDS,
  COMMENT_SUBTYPES,
  MAX_COCHANGE_FILES_PER_COMMIT,
  CochangeWindow,
  classifyComments,
  classifyCommitKind,
  commitDiffLines,
  detectForgottenSiblings,
  extractCommentText,
  matchCommitToSession,
  normalizeGitPath,
  parseCochangeHeader,
  parseCochangeLog,
  parseUnifiedDiff,
  readBlobText,
  runGit,
  type CochangeCommit,
  type CochangeGraph,
  type CommentSubtype,
  type CommitAuthorMode,
  type CommitHeader,
  type CommitKind,
  type CommitMeta,
  type CommitRecordRow,
  type CommitSymbolDeltaRow,
  type CommitTestDeltaRow,
  type FileDiffLines,
  type ForgottenSibling,
  type GitCommandResult,
};

export interface ExtractRepoCommitsOptions {
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly sessionWindows?: readonly RawRecord[] | undefined;
  readonly maxCommits?: number | undefined;
}

export interface GitExtractResult {
  readonly project_bucket: string;
  readonly repo_path: string;
  readonly commit_count: number;
  readonly commits: CommitRecordRow[];
  readonly symbol_deltas: CommitSymbolDeltaRow[];
  readonly test_deltas: CommitTestDeltaRow[];
  readonly cochange_edges: number;
}

function extractSingleCommit(
  repoPath: string,
  projectBucket: string,
  header: CommitHeader,
  cochangeGraph: CochangeGraph,
  sessionWindows: readonly RawRecord[],
): readonly [CommitRecordRow, CommitSymbolDeltaRow[], CommitTestDeltaRow[]] {
  const statuses = commitFileStatuses(repoPath, header);
  const touchedFiles = statuses.map(([, p]) => p);
  const [sessionId, authorMode] = matchCommitToSession(
    header.commit_ts,
    touchedFiles,
    sessionWindows,
  );
  const commitKind = classifyCommitKind(header.subject);
  const diffStats = aggregateDiffStats(commitDiffLines(repoPath, header));
  const perFileChurn: Record<string, number> = {};
  for (const p of touchedFiles) {
    perFileChurn[p] = diffStats.fileChurn[p] ?? 0;
  }
  const commitMeta: CommitMeta = {
    project_bucket: projectBucket,
    commit_sha: header.sha,
    commit_ts: header.commit_ts,
    session_id: sessionId,
    commit_author_mode: authorMode,
  };
  const commitRow: CommitRecordRow = {
    project_bucket: projectBucket,
    commit_sha: header.sha,
    parent_sha: header.parent_sha,
    commit_ts: header.commit_ts,
    commit_kind: commitKind,
    is_revert: commitKind === "revert",
    is_fixup: commitKind === "fixup",
    session_id: sessionId,
    commit_author_mode: authorMode,
    files_changed: touchedFiles.length,
    touched_files: touchedFiles,
    file_churn: perFileChurn,
    lines_added: diffStats.linesAdded,
    lines_removed: diffStats.linesRemoved,
    comments_added: diffStats.commentsAdded,
    comments_removed: diffStats.commentsRemoved,
    forgotten_siblings: detectForgottenSiblings(touchedFiles, cochangeGraph),
  };
  const [symRows, testRows] = extractFileAstDeltas(
    repoPath,
    header,
    statuses,
    commitMeta,
  );
  return [commitRow, symRows, testRows];
}

function extractCommitsWithCochange(
  repoPath: string,
  projectBucket: string,
  headers: readonly CommitHeader[],
  sessionWindows: readonly RawRecord[],
): readonly [
  CommitRecordRow[],
  CommitSymbolDeltaRow[],
  CommitTestDeltaRow[],
  number,
] {
  const history = fetchCochangeHistory(repoPath, headers, runGit);
  const window = new CochangeWindow(history);
  const extracted: (readonly [
    CommitRecordRow,
    CommitSymbolDeltaRow[],
    CommitTestDeltaRow[],
  ])[] = [];
  for (let i = headers.length - 1; i >= 0; i -= 1) {
    const header = headers[i]!;
    window.advanceBefore(header.sha, header.commit_epoch);
    extracted.push(
      extractSingleCommit(
        repoPath,
        projectBucket,
        header,
        window.buildGraph(),
        sessionWindows,
      ),
    );
  }
  const newest = headers[0]!;
  window.advanceThrough(newest.sha, newest.commit_epoch);
  let cochangeEdges = 0;
  for (const edges of Object.values(window.buildGraph())) {
    cochangeEdges += edges.length;
  }
  const commitRows: CommitRecordRow[] = [];
  const symbolDeltas: CommitSymbolDeltaRow[] = [];
  const testDeltas: CommitTestDeltaRow[] = [];
  for (let i = extracted.length - 1; i >= 0; i -= 1) {
    const [row, symRows, testRows] = extracted[i]!;
    commitRows.push(row);
    symbolDeltas.push(...symRows);
    testDeltas.push(...testRows);
  }
  return [commitRows, symbolDeltas, testDeltas, cochangeEdges];
}

function normalizeDisplayPath(raw: string): string {
  const norm = normalize(raw);
  return norm.length > 1 ? norm.replace(/\/+$/, "") : norm;
}

export function extractRepoCommits(
  repoPath: string,
  projectBucket: string,
  options: ExtractRepoCommitsOptions = {},
): GitExtractResult {
  const displayPath = normalizeDisplayPath(repoPath);
  const headers = listCommitHeaders(displayPath, {
    since: options.since ?? null,
    until: options.until ?? null,
    maxCommits: options.maxCommits ?? 200,
  });
  const [commitRows, symbolDeltas, testDeltas, cochangeEdges] =
    headers.length > 0
      ? extractCommitsWithCochange(
          displayPath,
          projectBucket,
          headers,
          options.sessionWindows ?? [],
        )
      : [[], [], [], 0];
  return {
    project_bucket: projectBucket,
    repo_path: displayPath,
    commit_count: commitRows.length,
    commits: commitRows,
    symbol_deltas: symbolDeltas,
    test_deltas: testDeltas,
    cochange_edges: cochangeEdges,
  };
}
