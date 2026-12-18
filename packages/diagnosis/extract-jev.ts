/**
 * JEV candidate extraction helpers for Stage 1 external anchor extraction.
 *
 * Parity port of `src/agent_introspection/diagnosis/extract_jev.py`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, posix, relative } from "node:path";
import { detectLanguage } from "./ast-metrics";
import { splitLines } from "./ast-metrics-types";
import { resolveRealPath, type RawRecord } from "./extract-bridges-paths";
import { sanitizeText } from "./extract-sources";
import { compareCodePoints } from "./fault-linkage-time";
import {
  commitDiffLines,
  extractCommentText,
  readBlobText,
  type CommitHeader,
  type FileDiffLines,
} from "./git-extract";
import { DEFAULT_MAX_SLICE_ITEMS } from "./jev-actions";
import { asInt } from "./sql";

const MAX_JEV_CANDIDATES = DEFAULT_MAX_SLICE_ITEMS;
const GOVERNANCE_RULE_FILES = new Set(["AGENTS.md", "CLAUDE.md", "SKILL.md"]);
const BULLET_RULE_RE = /^\s*(?:[-*+]|\d+\.)\s+(.+)$/;
const CODE_FENCE_RE = /^\s*(?:```|~~~)/;
const MIN_RULE_CHARS = 15;
const MIN_COMMENT_CHARS = 4;
const MAX_EXCERPT_CHARS = 500;

export interface JevCandidateItem {
  readonly item_id: string;
  readonly diff_summary?: string;
  readonly rule_text?: string;
  readonly comment_excerpt?: string;
}

export interface JevCandidatesMap {
  test_assertion_weakened?: JevCandidateItem[];
  rule_mechanizable?: JevCandidateItem[];
  comment_value?: JevCandidateItem[];
}

function isPlainRecord(val: unknown): val is RawRecord {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function testAssertionWeakenedCandidates(
  gitData: RawRecord,
): JevCandidateItem[] {
  const out: JevCandidateItem[] = [];
  const deltas = Array.isArray(gitData["test_deltas"])
    ? gitData["test_deltas"]
    : [];
  for (const td of deltas) {
    if (!isPlainRecord(td)) continue;
    const deltaAssert = asInt(td["delta_assertion_count"]);
    const deltaSkips = asInt(td["delta_skip_xfail_count"]);
    if (deltaAssert >= 0 && deltaSkips <= 0) continue;
    const filePath = sanitizeText(String(td["file_path"] ?? ""));
    const sha = String(td["commit_sha"] ?? "");
    const summary =
      `test_file=${filePath} delta_assertions=${deltaAssert} ` +
      `delta_skips=${deltaSkips} delta_mocks=${asInt(td["delta_mock_count"])}`;
    out.push({
      item_id: `${sha}:${filePath}`,
      diff_summary: sanitizeText(summary).slice(0, MAX_EXCERPT_CHARS),
    });
    if (out.length >= MAX_JEV_CANDIDATES) break;
  }
  return out;
}

function extractBulletRules(
  text: string,
  relPath: string,
  limit: number,
): JevCandidateItem[] {
  if (limit <= 0) return [];
  const out: JevCandidateItem[] = [];
  let inFence = false;
  const lines = splitLines(text);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!;
    if (CODE_FENCE_RE.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = BULLET_RULE_RE.exec(rawLine);
    if (match === null) continue;
    const cleaned = sanitizeText(match[1]!).trim();
    if (cleaned.length < MIN_RULE_CHARS) continue;
    out.push({
      item_id: `${relPath}:L${i + 1}`,
      rule_text: cleaned.slice(0, MAX_EXCERPT_CHARS),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function governanceRulePaths(ae18Block: RawRecord): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  const latest = ae18Block["latest_baseline"];
  if (isPlainRecord(latest) && isPlainRecord(latest["governance_files"])) {
    for (const p of Object.keys(latest["governance_files"]).sort(
      compareCodePoints,
    )) {
      if (GOVERNANCE_RULE_FILES.has(posix.basename(p)) && !seen.has(p)) {
        seen.add(p);
        paths.push(p);
      }
    }
  }
  for (const fallback of ["AGENTS.md", "CLAUDE.md"]) {
    if (!seen.has(fallback)) {
      seen.add(fallback);
      paths.push(fallback);
    }
  }
  return paths;
}

function baselineCommitSha(ae18Block: RawRecord): string {
  const latest = ae18Block["latest_baseline"];
  return isPlainRecord(latest) ? String(latest["commit_sha"] ?? "").trim() : "";
}

function isRelativeTo(candidate: string, base: string): boolean {
  const rel = relative(base, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function readGovernanceText(
  resolvedRepo: string,
  relPath: string,
  commitSha: string,
  useGit: boolean,
): string | null {
  if (useGit) {
    return commitSha ? readBlobText(resolvedRepo, commitSha, relPath) : null;
  }
  const candidate = resolveRealPath(join(resolvedRepo, relPath));
  if (!isRelativeTo(candidate, resolvedRepo)) return null;
  try {
    return statSync(candidate).isFile()
      ? readFileSync(candidate, "utf8")
      : null;
  } catch {
    return null;
  }
}

function ruleMechanizableCandidates(
  resolvedRepo: string,
  ae18Block: RawRecord,
  allowGitSubprocess: boolean,
): JevCandidateItem[] {
  const out: JevCandidateItem[] = [];
  const useGit = allowGitSubprocess && existsSync(join(resolvedRepo, ".git"));
  const commitSha = baselineCommitSha(ae18Block);
  for (const relPath of governanceRulePaths(ae18Block)) {
    if (out.length >= MAX_JEV_CANDIDATES) break;
    const text = readGovernanceText(resolvedRepo, relPath, commitSha, useGit);
    if (text === null) continue;
    out.push(
      ...extractBulletRules(text, relPath, MAX_JEV_CANDIDATES - out.length),
    );
  }
  return out;
}

function collectFileComments(
  shaPrefix: string,
  filePath: string,
  addedLines: readonly string[],
  out: JevCandidateItem[],
  limit: number,
): boolean {
  const lang = detectLanguage(filePath);
  if (lang === "unknown") return false;
  for (let idx = 0; idx < addedLines.length; idx += 1) {
    const comment = extractCommentText(String(addedLines[idx] ?? ""), lang);
    if (!comment) continue;
    const cleaned = sanitizeText(comment).trim();
    if (cleaned.length < MIN_COMMENT_CHARS) continue;
    out.push({
      item_id: `${shaPrefix}:${filePath}:${idx}`,
      comment_excerpt: cleaned.slice(0, MAX_EXCERPT_CHARS),
    });
    if (out.length >= limit) return true;
  }
  return false;
}

export function extractCommentCandidatesFromDiff(
  commitSha: string,
  diffMap: Readonly<Record<string, FileDiffLines>>,
  limit: number,
): JevCandidateItem[] {
  if (limit <= 0) return [];
  const out: JevCandidateItem[] = [];
  const shaPrefix = commitSha ? commitSha.slice(0, 12) : "commit";
  for (const filePath of Object.keys(diffMap).sort(compareCodePoints)) {
    const addedLines = diffMap[filePath]?.added ?? [];
    if (collectFileComments(shaPrefix, filePath, addedLines, out, limit)) {
      return out;
    }
  }
  return out;
}

function extractPrepopulatedBlock(
  block: readonly unknown[],
  out: JevCandidateItem[],
): void {
  for (let idx = 0; idx < block.length; idx += 1) {
    if (out.length >= MAX_JEV_CANDIDATES) return;
    const item = block[idx];
    const rawText = isPlainRecord(item)
      ? String(item["comment_excerpt"] || item["text"] || "").trim()
      : String(item ?? "").trim();
    const itemId = isPlainRecord(item)
      ? String(item["item_id"] || `comment-${idx}`)
      : `comment-${idx}`;
    const cleaned = sanitizeText(rawText).trim();
    if (cleaned.length < MIN_COMMENT_CHARS) continue;
    out.push({
      item_id: sanitizeText(itemId),
      comment_excerpt: cleaned.slice(0, MAX_EXCERPT_CHARS),
    });
  }
}

function prepopulatedCommentCandidates(gitData: RawRecord): JevCandidateItem[] {
  const out: JevCandidateItem[] = [];
  const sources: unknown[] = [gitData["comment_excerpts"]];
  const commits = Array.isArray(gitData["commits"]) ? gitData["commits"] : [];
  for (const commit of commits) {
    if (!isPlainRecord(commit)) continue;
    const excerpts = commit["comment_excerpts"];
    sources.push(
      Array.isArray(excerpts) && excerpts.length > 0
        ? excerpts
        : commit["added_comments"],
    );
  }
  for (const block of sources) {
    if (!Array.isArray(block)) continue;
    extractPrepopulatedBlock(block, out);
    if (out.length >= MAX_JEV_CANDIDATES) return out;
  }
  return out;
}

function commitHeaderForComments(commit: unknown): CommitHeader | null {
  if (!isPlainRecord(commit)) return null;
  const counts = commit["comments_added"];
  const hasAdded =
    isPlainRecord(counts) && Object.values(counts).some((v) => asInt(v) > 0);
  const sha = hasAdded ? String(commit["commit_sha"] ?? "").trim() : "";
  if (!sha) return null;
  const parent = commit["parent_sha"];
  return {
    sha,
    parent_sha:
      typeof parent === "string" && parent.trim() ? parent.trim() : null,
    commit_ts: String(commit["commit_ts"] ?? ""),
    commit_epoch: 0,
    subject: "",
  };
}

function commentValueCandidates(
  repo: string,
  gitData: RawRecord,
  allowGit: boolean,
): JevCandidateItem[] {
  const out = prepopulatedCommentCandidates(gitData);
  const hasGit = allowGit && existsSync(join(repo, ".git"));
  if (out.length >= MAX_JEV_CANDIDATES || !hasGit) return out;
  const commits = Array.isArray(gitData["commits"]) ? gitData["commits"] : [];
  for (const commit of commits) {
    if (out.length >= MAX_JEV_CANDIDATES) break;
    const header = commitHeaderForComments(commit);
    if (header === null) continue;
    const rem = MAX_JEV_CANDIDATES - out.length;
    const items = extractCommentCandidatesFromDiff(
      header.sha,
      commitDiffLines(repo, header),
      rem,
    );
    out.push(...items);
  }
  return out;
}

export function buildJevCandidates(
  resolvedRepo: string,
  gitData: RawRecord,
  ae18Block: RawRecord,
  options: { readonly allowGitSubprocess: boolean },
): JevCandidatesMap {
  const allow = options.allowGitSubprocess;
  const candidates: JevCandidatesMap = {};
  const weakened = testAssertionWeakenedCandidates(gitData);
  if (weakened.length > 0) candidates.test_assertion_weakened = weakened;
  const rules = ruleMechanizableCandidates(resolvedRepo, ae18Block, allow);
  if (rules.length > 0) candidates.rule_mechanizable = rules;
  const comments = commentValueCandidates(resolvedRepo, gitData, allow);
  if (comments.length > 0) candidates.comment_value = comments;
  return candidates;
}
