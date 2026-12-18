/**
 * Diff-stat aggregation and AST/test-quality delta builders for git extraction.
 *
 * Parity port of delta helpers in `src/agent_introspection/diagnosis/git_extract.py`.
 */

import {
  analyzeSource,
  detectLanguage,
  diffFileSnapshots,
  isTestFile,
  type FileSnapshot,
  type SymbolDelta,
  type TestQualityMetrics,
} from "./ast-metrics";
import type { ForgottenSibling } from "./git-cochange";
import {
  COMMENT_SUBTYPES,
  classifyComments,
  emptyCommentCounts,
  type CommentSubtype,
  type CommitKind,
} from "./git-extract-comments";
import {
  readBlobText,
  type CommitHeader,
  type FileDiffLines,
} from "./git-extract-git";
import type { CommitAuthorMode } from "./git-extract-session";

export interface CommitMeta {
  readonly project_bucket: string;
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly session_id: string | null;
  readonly commit_author_mode: CommitAuthorMode;
}

export interface CommitRecordRow extends CommitMeta {
  readonly parent_sha: string | null;
  readonly commit_kind: CommitKind;
  readonly is_revert: boolean;
  readonly is_fixup: boolean;
  readonly files_changed: number;
  readonly touched_files: string[];
  readonly file_churn: Record<string, number>;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly comments_added: Record<CommentSubtype, number>;
  readonly comments_removed: Record<CommentSubtype, number>;
  readonly forgotten_siblings: ForgottenSibling[];
}

export interface CommitSymbolDeltaRow extends CommitMeta, SymbolDelta {}

export interface CommitTestDeltaRow extends CommitMeta {
  readonly file_path: string;
  readonly language: string;
  readonly change_type: "created" | "modified" | "deleted";
  readonly before: TestQualityMetrics | null;
  readonly after: TestQualityMetrics | null;
  readonly delta_test_count: number;
  readonly delta_assertion_count: number;
  readonly delta_zero_assertion_tests: number;
  readonly delta_mock_count: number;
  readonly delta_skip_xfail_count: number;
  readonly delta_sleep_wait_markers: number;
}

export interface AggregatedDiffStats {
  readonly linesAdded: number;
  readonly linesRemoved: number;
  readonly fileChurn: Record<string, number>;
  readonly commentsAdded: Record<CommentSubtype, number>;
  readonly commentsRemoved: Record<CommentSubtype, number>;
}

function tqDelta(
  afterTq: TestQualityMetrics | null,
  beforeTq: TestQualityMetrics | null,
  key: keyof TestQualityMetrics,
): number {
  return (afterTq ? afterTq[key] : 0) - (beforeTq ? beforeTq[key] : 0);
}

export function buildTestDelta(
  meta: CommitMeta,
  filePath: string,
  before: FileSnapshot | null,
  after: FileSnapshot | null,
): CommitTestDeltaRow {
  const beforeTq = before !== null ? before.test_quality : null;
  const afterTq = after !== null ? after.test_quality : null;
  const changeType: "created" | "modified" | "deleted" =
    before === null ? "created" : after === null ? "deleted" : "modified";
  const anchor = after ?? before;
  const language = anchor !== null ? anchor.language : detectLanguage(filePath);
  return {
    ...meta,
    file_path: filePath,
    language,
    change_type: changeType,
    before: beforeTq !== null ? { ...beforeTq } : null,
    after: afterTq !== null ? { ...afterTq } : null,
    delta_test_count: tqDelta(afterTq, beforeTq, "test_count"),
    delta_assertion_count: tqDelta(afterTq, beforeTq, "assertion_count"),
    delta_zero_assertion_tests: tqDelta(
      afterTq,
      beforeTq,
      "zero_assertion_tests",
    ),
    delta_mock_count: tqDelta(afterTq, beforeTq, "mock_count"),
    delta_skip_xfail_count: tqDelta(afterTq, beforeTq, "skip_xfail_count"),
    delta_sleep_wait_markers: tqDelta(afterTq, beforeTq, "sleep_wait_markers"),
  };
}

export function aggregateDiffStats(
  diffMap: Readonly<Record<string, FileDiffLines>>,
): AggregatedDiffStats {
  let linesAdded = 0;
  let linesRemoved = 0;
  const fileChurn: Record<string, number> = {};
  const commentsAdded = emptyCommentCounts();
  const commentsRemoved = emptyCommentCounts();
  for (const [filePath, diffLines] of Object.entries(diffMap)) {
    const addedCount = diffLines.added.length;
    const removedCount = diffLines.removed.length;
    linesAdded += addedCount;
    linesRemoved += removedCount;
    fileChurn[filePath] = addedCount + removedCount;
    const lang = detectLanguage(filePath);
    const addedMap = classifyComments(diffLines.added, lang);
    const removedMap = classifyComments(diffLines.removed, lang);
    for (const kind of COMMENT_SUBTYPES) {
      commentsAdded[kind] += addedMap[kind];
      commentsRemoved[kind] += removedMap[kind];
    }
  }
  return {
    linesAdded,
    linesRemoved,
    fileChurn,
    commentsAdded,
    commentsRemoved,
  };
}

export function extractFileAstDeltas(
  repoPath: string,
  header: CommitHeader,
  fileStatuses: readonly (readonly [string, string])[],
  commitMeta: CommitMeta,
): readonly [CommitSymbolDeltaRow[], CommitTestDeltaRow[]] {
  const symbolRows: CommitSymbolDeltaRow[] = [];
  const testRows: CommitTestDeltaRow[] = [];
  for (const [status, filePath] of fileStatuses) {
    if (detectLanguage(filePath) === "unknown") continue;
    const beforeSrc =
      header.parent_sha !== null && status !== "A"
        ? readBlobText(repoPath, header.parent_sha, filePath)
        : null;
    const afterSrc =
      status !== "D" ? readBlobText(repoPath, header.sha, filePath) : null;
    const beforeSnap =
      beforeSrc !== null ? analyzeSource(filePath, beforeSrc) : null;
    const afterSnap =
      afterSrc !== null ? analyzeSource(filePath, afterSrc) : null;
    for (const delta of diffFileSnapshots(beforeSnap, afterSnap)) {
      symbolRows.push({ ...commitMeta, ...delta });
    }
    if (isTestFile(filePath)) {
      testRows.push(
        buildTestDelta(commitMeta, filePath, beforeSnap, afterSnap),
      );
    }
  }
  return [symbolRows, testRows];
}
