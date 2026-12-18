/**
 * Session-window commit attribution and path overlap scoring.
 *
 * Parity port of session matching in `src/agent_introspection/diagnosis/git_extract.py`.
 */

import type { RawRecord } from "./extract-bridges-paths";
import { compareCodePoints, parseTimestampUtc } from "./fault-linkage-time";

const SESSION_BEFORE_GRACE_S = 60;
const SESSION_AFTER_GRACE_S = 300;

export type CommitAuthorMode = "agent_matched" | "unmatched_commit";

export function normalizeGitPath(raw: string): string {
  let normalized = raw.replaceAll("\\", "/").trim();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function pathsOverlap(
  gitFiles: readonly string[],
  sessionFiles: readonly string[],
): number {
  const normGit = gitFiles.filter(Boolean).map(normalizeGitPath);
  const normSess = sessionFiles.filter(Boolean).map(normalizeGitPath);
  if (normGit.length === 0 || normSess.length === 0) return 0;
  let matched = 0;
  for (const rel of normGit) {
    const suffix = `/${rel}`;
    if (normSess.some((cand) => cand === rel || cand.endsWith(suffix))) {
      matched += 1;
    }
  }
  return matched;
}

function nonEmptyFilesField(val: unknown): unknown {
  if (typeof val === "string") return val.length > 0 ? val : null;
  if (Array.isArray(val)) return val.length > 0 ? val : null;
  return null;
}

function windowFiles(window: RawRecord): string[] {
  const raw =
    nonEmptyFilesField(window["edited_files"]) ??
    nonEmptyFilesField(window["touched_files"]) ??
    nonEmptyFilesField(window["targets"]);
  if (typeof raw === "string") return [raw];
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  return [];
}

interface SessionCandidateScore {
  readonly negOverlap: number;
  readonly distance: number;
  readonly sessionId: string;
}

function parseWindowBounds(
  window: RawRecord,
): readonly [string, number, number] | null {
  const sessionId = window["session_id"] ? String(window["session_id"]) : "";
  const startRaw = window["start_ts"] ? String(window["start_ts"]) : "";
  const endRaw = window["end_ts"] ? String(window["end_ts"]) : startRaw;
  if (!sessionId || !startRaw) return null;
  try {
    return [sessionId, parseTimestampUtc(startRaw), parseTimestampUtc(endRaw)];
  } catch {
    return null;
  }
}

function scoreSessionCandidate(
  commitEpoch: number,
  touchedFiles: readonly string[],
  window: RawRecord,
): SessionCandidateScore | null {
  const parsed = parseWindowBounds(window);
  if (parsed === null) return null;
  const [sessionId, startEpoch, endEpoch] = parsed;
  if (
    commitEpoch < startEpoch - SESSION_BEFORE_GRACE_S ||
    commitEpoch > endEpoch + SESSION_AFTER_GRACE_S
  ) {
    return null;
  }
  const overlap = pathsOverlap(touchedFiles, windowFiles(window));
  if (overlap === 0) return null;
  const distance =
    startEpoch <= commitEpoch && commitEpoch <= endEpoch
      ? 0.0
      : Math.min(
          Math.abs(commitEpoch - startEpoch),
          Math.abs(commitEpoch - endEpoch),
        );
  return { negOverlap: -overlap, distance, sessionId };
}

function compareCandidateScores(
  a: SessionCandidateScore,
  b: SessionCandidateScore,
): number {
  return (
    a.negOverlap - b.negOverlap ||
    a.distance - b.distance ||
    compareCodePoints(a.sessionId, b.sessionId)
  );
}

export function matchCommitToSession(
  commitTs: string,
  touchedFiles: readonly string[],
  sessionWindows: readonly RawRecord[],
): readonly [string | null, CommitAuthorMode] {
  if (touchedFiles.length === 0 || sessionWindows.length === 0) {
    return [null, "unmatched_commit"];
  }
  let commitEpoch: number;
  try {
    commitEpoch = parseTimestampUtc(commitTs);
  } catch {
    return [null, "unmatched_commit"];
  }
  let best: SessionCandidateScore | null = null;
  for (const window of sessionWindows) {
    const candidate = scoreSessionCandidate(commitEpoch, touchedFiles, window);
    if (
      candidate !== null &&
      (best === null || compareCandidateScores(candidate, best) < 0)
    ) {
      best = candidate;
    }
  }
  return best === null
    ? [null, "unmatched_commit"]
    : [best.sessionId, "agent_matched"];
}
