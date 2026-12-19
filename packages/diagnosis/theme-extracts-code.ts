/**
 * AE-18 baseline, regime marker, AST snapshot, and fault-linkage extract normalizers.
 *
 * Parity port of code/fault normalizers in `src/agent_introspection/diagnosis/theme_extracts.py`.
 */

import { asInt, asOptFloat } from "./sql";
import {
  type ExtractRecord,
  type MutableExtractRecord,
  type ObservationDateInput,
  commitEpoch,
  futureCommitShas,
  isAfterObservationDate,
  isRecord,
  isSequence,
  posixBasename,
  getStringField,
  resolveAe18BaselineSnapshot,
} from "./theme-extracts-shared";
import { sanitizeText } from "./themes";

function isSkillPath(path: string): boolean {
  return (
    posixBasename(path) === "SKILL.md" ||
    path.startsWith(".agents/skills/") ||
    path.startsWith(".claude/skills/")
  );
}

export function ae18BaselineForThemes(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord {
  const ae18 = extractData["ae18"];
  if (!isRecord(ae18)) return {};
  const latest = resolveAe18BaselineSnapshot(ae18, observationDate);
  if (latest === null) return {};
  const gates: ExtractRecord = isRecord(latest["gates"]) ? latest["gates"] : {};
  const govPaths = isRecord(latest["governance_files"])
    ? Object.keys(latest["governance_files"])
    : [];
  const hasAgentsMd = govPaths.some((p) => posixBasename(p) === "AGENTS.md");
  const hasClaudeMd = govPaths.some((p) => posixBasename(p) === "CLAUDE.md");
  const skillsCount = govPaths.filter(isSkillPath).length;
  return {
    has_agents_md: hasAgentsMd || Boolean(gates["agents_md"]),
    has_claude_md: hasClaudeMd,
    skills_count: skillsCount,
    total_instruction_bytes: asInt(latest["total_governance_bytes"]),
    pre_commit_present: Boolean(gates["pre_commit"]),
    ci_present: Boolean(gates["ci"]),
  };
}

function formatChangepointKind(cats: unknown): string {
  if (Array.isArray(cats))
    return cats.map((c) => String(c)).join(",") || "governance";
  if (typeof cats === "string")
    return Array.from(cats).join(",") || "governance";
  return "governance";
}

export function regimeMarkersFromExtract(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const ae18 = extractData["ae18"];
  if (!isRecord(ae18)) return [];
  const rawCps = ae18["changepoints"];
  if (!isSequence(rawCps)) return [];
  const markers: MutableExtractRecord[] = [];
  for (const cp of rawCps) {
    if (
      !isRecord(cp) ||
      isAfterObservationDate(cp["commit_ts"], observationDate)
    ) {
      continue;
    }
    const date = getStringField(cp, "commit_ts", "").slice(0, 10);
    if (date.length !== 10) continue;
    markers.push({
      date,
      kind: formatChangepointKind(cp["categories"]),
      label: sanitizeText(getStringField(cp, "subject", "")).slice(0, 80),
      commit_sha: getStringField(cp, "commit_sha", "").slice(0, 12),
    });
  }
  return markers;
}

export function currentTestDeltas(
  testDeltas: unknown,
  observationDate: ObservationDateInput = null,
): ExtractRecord[] {
  if (!isSequence(testDeltas)) return [];
  const latest = new Map<string, readonly [number, ExtractRecord]>();
  for (const td of testDeltas) {
    if (!isRecord(td)) continue;
    if (isAfterObservationDate(td["commit_ts"], observationDate)) continue;
    const path = getStringField(td, "file_path", "");
    const epoch = commitEpoch(td);
    const current = latest.get(path);
    if (current === undefined || epoch > current[0]) {
      latest.set(path, [epoch, td]);
    }
  }
  const out: ExtractRecord[] = [];
  for (const [, td] of latest.values()) {
    if (isRecord(td["after"])) out.push(td);
  }
  return out;
}

function buildCommentOnlyEntry(
  commit: unknown,
  seenShas: Set<string>,
  observationDate: ObservationDateInput,
): MutableExtractRecord | null {
  if (
    !isRecord(commit) ||
    isAfterObservationDate(commit["commit_ts"], observationDate)
  ) {
    return null;
  }
  const comments = commit["comments_added"];
  if (!isRecord(comments)) return null;
  const sha = getStringField(commit, "commit_sha", "");
  if (sha && seenShas.has(sha)) return null;
  if (sha) seenShas.add(sha);
  if (!Object.values(comments).some((v) => asInt(v) > 0)) return null;
  return {
    is_test_file: false,
    comment_only: true,
    comment_subtypes: { ...comments },
  };
}

export function commentOnlySnapshots(
  commits: unknown,
  attachedShas: ReadonlySet<string>,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  if (!isSequence(commits)) return [];
  const out: MutableExtractRecord[] = [];
  const seenShas = new Set(attachedShas);
  for (const commit of commits) {
    const entry = buildCommentOnlyEntry(commit, seenShas, observationDate);
    if (entry !== null) out.push(entry);
  }
  return out;
}

function buildTestSnapshot(td: ExtractRecord): MutableExtractRecord {
  const after = td["after"] as ExtractRecord;
  const entry: MutableExtractRecord = {
    is_test_file: true,
    file_path: getStringField(td, "file_path", ""),
    language: getStringField(td, "language", "unknown"),
    assertion_count: asInt(after["assertion_count"]),
    mock_to_assertion_ratio: asOptFloat(after["mock_to_assertion_ratio"]),
    control_flow_count: asInt(after["in_test_control_flow"]),
    sleep_wait_markers: asInt(after["sleep_wait_markers"]),
  };
  if (
    after["zero_assertion_tests"] !== null &&
    after["zero_assertion_tests"] !== undefined
  ) {
    entry["zero_assertion_tests"] = asInt(after["zero_assertion_tests"]);
  }
  if (after["test_count"] !== null && after["test_count"] !== undefined) {
    entry["test_count"] = asInt(after["test_count"]);
  }
  return entry;
}

function buildSymbolSnapshot(
  sd: ExtractRecord,
  sha: string,
  commentsBySha: ReadonlyMap<string, ExtractRecord>,
  attachedComments: Set<string>,
): MutableExtractRecord {
  const slocAfter = Object.hasOwn(sd, "after_sloc")
    ? sd["after_sloc"]
    : (sd["sloc_after"] ?? null);
  const cognitiveAfter = Object.hasOwn(sd, "after_cognitive")
    ? sd["after_cognitive"]
    : (sd["cognitive_after"] ?? null);
  const slocDeltaRaw = Object.hasOwn(sd, "delta_sloc")
    ? sd["delta_sloc"]
    : sd["sloc_delta"];
  const cogDeltaRaw = Object.hasOwn(sd, "delta_cognitive")
    ? sd["delta_cognitive"]
    : sd["cognitive_delta"];
  const entry: MutableExtractRecord = {
    is_test_file: false,
    file_path: getStringField(sd, "file_path", ""),
    language: getStringField(sd, "language", "unknown"),
    change_type: getStringField(sd, "change_type", "modified"),
    sloc_after: slocAfter,
    cognitive_after: cognitiveAfter,
    sloc_delta: asInt(slocDeltaRaw),
    cognitive_delta: asInt(cogDeltaRaw),
  };
  if (sha && commentsBySha.has(sha) && !attachedComments.has(sha)) {
    entry["comment_subtypes"] = commentsBySha.get(sha)!;
    attachedComments.add(sha);
  }
  return entry;
}

function indexCommentsBySha(
  rawCommits: unknown,
  observationDate: ObservationDateInput,
): Map<string, ExtractRecord> {
  const commentsBySha = new Map<string, ExtractRecord>();
  if (!isSequence(rawCommits)) return commentsBySha;
  for (const c of rawCommits) {
    if (
      isRecord(c) &&
      isRecord(c["comments_added"]) &&
      !isAfterObservationDate(c["commit_ts"], observationDate)
    ) {
      commentsBySha.set(
        getStringField(c, "commit_sha", ""),
        c["comments_added"],
      );
    }
  }
  return commentsBySha;
}

export function astSnapshotsFromExtract(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const gitBlock = extractData["git"];
  if (!isRecord(gitBlock)) return [];
  const futureShas = futureCommitShas(extractData, observationDate);
  const snapshots: MutableExtractRecord[] = currentTestDeltas(
    gitBlock["test_deltas"],
    observationDate,
  ).map(buildTestSnapshot);
  const commentsBySha = indexCommentsBySha(
    gitBlock["commits"],
    observationDate,
  );
  const attachedComments = new Set<string>();
  const rawSymbols = gitBlock["symbol_deltas"];
  if (isSequence(rawSymbols)) {
    for (const sd of rawSymbols) {
      if (!isRecord(sd) || Boolean(sd["is_test_file"])) continue;
      const sha = getStringField(sd, "commit_sha", "");
      if (
        isAfterObservationDate(sd["commit_ts"], observationDate) ||
        (sha && futureShas.has(sha))
      ) {
        continue;
      }
      snapshots.push(
        buildSymbolSnapshot(sd, sha, commentsBySha, attachedComments),
      );
    }
  }
  snapshots.push(
    ...commentOnlySnapshots(
      gitBlock["commits"],
      attachedComments,
      observationDate,
    ),
  );
  return snapshots;
}
