/**
 * Jev diagnostic action candidate extraction and observation-date filtering.
 *
 * Parity port of Jev candidate helpers in `src/agent_introspection/diagnosis/theme_extracts.py`.
 */

import { asInt } from "./sql";
import {
  type ExtractRecord,
  MAX_JEV_CANDIDATES,
  type MutableExtractRecord,
  type ObservationDateInput,
  futureCommitShas,
  isAfterObservationDate,
  isRecord,
  isSequence,
  itemTs,
  normalizeObservationDate,
  getStringField,
  getTruthyString,
  resolveAe18BaselineSnapshot,
} from "./theme-extracts-shared";
import { sanitizeText } from "./themes";

export interface CollectTextCandidatesOptions {
  readonly fieldKey: string;
  readonly idPrefix: string;
  readonly observationDate: ObservationDateInput;
}

export interface ExplicitJevExclusionOptions {
  readonly observationDate: ObservationDateInput;
  readonly futureShas: ReadonlySet<string>;
  readonly allowedRulePaths: ReadonlySet<string> | null;
}

export function deriveWeakenedTestCandidates(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const gitBlock = extractData["git"];
  if (!isRecord(gitBlock)) return [];
  const rawDeltas = gitBlock["test_deltas"];
  if (!isSequence(rawDeltas)) return [];
  const weakened: MutableExtractRecord[] = [];
  for (const td of rawDeltas) {
    if (!isRecord(td)) continue;
    if (isAfterObservationDate(td["commit_ts"], observationDate)) continue;
    const dAssert = asInt(td["delta_assertion_count"]);
    const dSkip = asInt(td["delta_skip_xfail_count"]);
    if (dAssert < 0 || dSkip > 0) {
      const sha = getStringField(td, "commit_sha", "");
      const fpath = getStringField(td, "file_path", "");
      const dMock = asInt(td["delta_mock_count"]);
      weakened.push({
        item_id: `${sha}:${fpath}`,
        diff_summary: sanitizeText(
          `test_file=${fpath} delta_assertions=${dAssert} ` +
            `delta_skips=${dSkip} delta_mocks=${dMock}`,
        ),
      });
      if (weakened.length >= MAX_JEV_CANDIDATES) break;
    }
  }
  return weakened;
}

function extractTextCandidate(
  item: unknown,
  idx: number,
  options: CollectTextCandidatesOptions,
): MutableExtractRecord | null {
  let rawText: string;
  let itemId: string;
  if (isRecord(item)) {
    if (isAfterObservationDate(itemTs(item), options.observationDate)) {
      return null;
    }
    rawText = (
      getTruthyString(item, options.fieldKey, "") ||
      getTruthyString(item, "text", "")
    ).trim();
    itemId = getTruthyString(item, "item_id", `${options.idPrefix}-${idx}`);
  } else {
    rawText = (item === null || item === undefined ? "" : String(item)).trim();
    itemId = `${options.idPrefix}-${idx}`;
  }
  const cleaned = sanitizeText(rawText).trim();
  if (!cleaned) return null;
  return {
    item_id: sanitizeText(itemId),
    [options.fieldKey]: cleaned,
  };
}

export function collectTextCandidates(
  sources: readonly unknown[],
  options: CollectTextCandidatesOptions,
): MutableExtractRecord[] {
  const out: MutableExtractRecord[] = [];
  for (const block of sources) {
    if (!isSequence(block)) continue;
    for (let idx = 0; idx < block.length; idx += 1) {
      if (out.length >= MAX_JEV_CANDIDATES) return out;
      const cand = extractTextCandidate(block[idx], idx, options);
      if (cand !== null) out.push(cand);
    }
  }
  return out;
}

export function deriveRuleCandidates(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const sources: unknown[] = [extractData["governance_rules"]];
  const ae18 = extractData["ae18"];
  if (isRecord(ae18)) {
    sources.push(ae18["governance_rules"]);
    const latest = resolveAe18BaselineSnapshot(ae18, observationDate);
    if (latest !== null) sources.push(latest["governance_rules"]);
  }
  const gitBlock = extractData["git"];
  if (isRecord(gitBlock)) sources.push(gitBlock["governance_rules"]);
  return collectTextCandidates(sources, {
    fieldKey: "rule_text",
    idPrefix: "rule",
    observationDate,
  });
}

function isNonEmptyValue(val: unknown): boolean {
  if (!val) return false;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

export function deriveCommentCandidates(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): MutableExtractRecord[] {
  const gitBlock = extractData["git"];
  if (!isRecord(gitBlock)) return [];
  const sources: unknown[] = [gitBlock["comment_excerpts"]];
  const commits = gitBlock["commits"];
  if (isSequence(commits)) {
    for (const commit of commits) {
      if (
        isRecord(commit) &&
        !isAfterObservationDate(commit["commit_ts"], observationDate)
      ) {
        const primary = commit["comment_excerpts"];
        sources.push(
          isNonEmptyValue(primary) ? primary : commit["added_comments"],
        );
      }
    }
  }
  return collectTextCandidates(sources, {
    fieldKey: "comment_excerpt",
    idPrefix: "comment",
    observationDate,
  });
}

export function allowedRulePathsAtCutoff(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput,
): Set<string> | null {
  const obsIso = normalizeObservationDate(observationDate);
  if (obsIso === null) return null;
  const ae18 = extractData["ae18"];
  if (!isRecord(ae18)) return null;
  const latest = ae18["latest_baseline"];
  if (
    !isRecord(latest) ||
    !isAfterObservationDate(latest["commit_ts"], obsIso)
  ) {
    return null;
  }
  const resolved = resolveAe18BaselineSnapshot(ae18, obsIso);
  if (resolved === null) return new Set();
  const gov = resolved["governance_files"];
  return isRecord(gov) ? new Set(Object.keys(gov)) : new Set();
}

export function explicitJevItemExcluded(
  actionId: string,
  item: ExtractRecord,
  options: ExplicitJevExclusionOptions,
): boolean {
  if (isAfterObservationDate(itemTs(item), options.observationDate)) {
    return true;
  }
  const sha = getTruthyString(item, "commit_sha", "").trim();
  const itemId = getTruthyString(item, "item_id", "");
  const colonIdx = itemId.indexOf(":");
  const prefix = (colonIdx >= 0 ? itemId.slice(0, colonIdx) : itemId).trim();
  if (
    (sha && options.futureShas.has(sha)) ||
    (prefix && options.futureShas.has(prefix))
  ) {
    return true;
  }
  if (actionId === "rule_mechanizable" && options.allowedRulePaths !== null) {
    const lineIdx = itemId.lastIndexOf(":L");
    const relPath = lineIdx >= 0 ? itemId.slice(0, lineIdx) : itemId;
    return !options.allowedRulePaths.has(relPath);
  }
  return false;
}

function filterExplicitJevCandidates(
  explicit: unknown,
  options: ExplicitJevExclusionOptions,
): Record<string, MutableExtractRecord[]> {
  const out: Record<string, MutableExtractRecord[]> = {};
  if (!isRecord(explicit)) return out;
  for (const [actionId, val] of Object.entries(explicit)) {
    if (!isSequence(val)) continue;
    const items = val
      .filter(
        (item): item is ExtractRecord =>
          isRecord(item) && !explicitJevItemExcluded(actionId, item, options),
      )
      .map((item) => ({ ...item }));
    if (items.length > 0) out[actionId] = items.slice(0, MAX_JEV_CANDIDATES);
  }
  return out;
}

const JEV_DERIVATIONS: readonly (readonly [
  string,
  (data: ExtractRecord, obs: ObservationDateInput) => MutableExtractRecord[],
])[] = [
  ["test_assertion_weakened", deriveWeakenedTestCandidates],
  ["rule_mechanizable", deriveRuleCandidates],
  ["comment_value", deriveCommentCandidates],
];

export function jevCandidatesFromExtract(
  extractData: ExtractRecord,
  observationDate: ObservationDateInput = null,
): Record<string, MutableExtractRecord[]> {
  const out = filterExplicitJevCandidates(extractData["jev_candidates"], {
    observationDate,
    futureShas: futureCommitShas(extractData, observationDate),
    allowedRulePaths: allowedRulePathsAtCutoff(extractData, observationDate),
  });
  for (const [actionId, deriveFn] of JEV_DERIVATIONS) {
    if (!Object.hasOwn(out, actionId)) {
      const derived = deriveFn(extractData, observationDate);
      if (derived.length > 0) out[actionId] = derived;
    }
  }
  return out;
}
