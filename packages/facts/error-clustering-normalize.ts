/**
 * Error signature normalization, redaction, and feature extraction.
 *
 * Parity port of the normalization half of `src/agent_introspection/facts/error_clustering.py`.
 */

import { createHash } from "node:crypto";
import {
  redactCoreSecrets,
  redactHomePaths,
  redactLongTokens,
  redactOpaqueTokens,
} from "../core/redact";

export const DEFAULT_MAX_EXEMPLAR_LEN = 80;
export const DEFAULT_SIMILARITY_THRESHOLD = 0.55;
export const DEFAULT_MIN_CLUSTER_COUNT = 2;
export const DEFAULT_MAX_CLUSTERS = 25;

export const MAX_TOP_TERMS = 5;
export const MAX_SAMPLE_SIGNATURES = 5;

const CHAR_NGRAM_MIN = 3;
const CHAR_NGRAM_MAX = 5;

const PLACEHOLDERS: readonly string[] = [
  "<UUID>",
  "<HEX>",
  "<LINE>",
  "<TS>",
  "<PORT>",
  "<TMP>",
  "<NUM>",
  "<IP>",
  "[REDACTED]",
];

const PLACEHOLDER_LOWER_MAP: readonly (readonly [string, string])[] =
  PLACEHOLDERS.map((token) => [token.toLowerCase(), token] as const);

export const STOP_WORDS: ReadonlySet<string> = new Set(
  "a an and are as at be by for from in is it no not of on or that the to was with".split(
    " ",
  ),
);

const WHITESPACE_RE = /\s+/g;
const TEMP_PATH_RE =
  /(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/[^\s'":;,)]+/g;
const UUID_RE =
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const ISO_TS_RE =
  /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const TIME_RE = /\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g;
const IPV4_PORT_RE = /\b(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\b/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const WILDCARD_PORT_RE = /(?:\[::\]|::):\d{1,5}\b/g;
const LOCALHOST_PORT_RE = /\blocalhost:\d{1,5}\b/gi;
const PORT_WORD_RE = /\b(port\s*[=:]?\s*)\d{1,5}\b/gi;
const LINE_WORD_RE = /\bline\s+\d+(?:(?:\s*,\s*|\s+)col(?:umn)?\s+\d+)?\b/gi;
const LINE_COLON_RE = /(?<=\S):\d+(?::\d+)?(?=$|[\s,)\]'":])/g;
const LINE_PAREN_RE = /\(\d+,\s*\d+\)/g;
const HEX_RE =
  /\b0x[0-9a-fA-F]{4,}\b|\b(?=[0-9a-fA-F]*[a-fA-F])(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{7,}\b|\b[a-f]{8,}\b/g;
const UNIT_NUM_RE =
  /\b\d+(?:\.\d+)?(?:ns|us|\u00b5s|\u03bcs|ms|s|b|kb|mb|gb|kib|mib|gib)\b/gi;
const PLAIN_NUM_RE = /\b\d+(?:\.\d+)?\b/g;
const PLACEHOLDER_STRIP_RE =
  /<(?:UUID|HEX|LINE|TS|PORT|TMP|NUM|IP)>|\[REDACTED\]/gi;
const WORD_TOKEN_RE = /[a-z0-9_]{2,}/g;
const DIGITS_ONLY_RE = /^\d+$/;

export interface ErrorRecord {
  readonly signature: string;
  readonly count?: number | undefined;
  readonly command_head?: string | undefined;
  readonly error_category?: string | undefined;
  readonly harness?: string | undefined;
  readonly project_bucket?: string | undefined;
}

export interface ErrorCluster {
  readonly cluster_id: string;
  readonly exemplar: string;
  readonly normalized_pattern: string;
  readonly total_count: number;
  readonly unique_signatures: number;
  readonly harnesses: readonly string[];
  readonly project_buckets: readonly string[];
  readonly top_terms: readonly string[];
  readonly sample_signatures: readonly string[];
}

export interface ErrorClusterSummary {
  readonly total_events: number;
  readonly clustered_events: number;
  readonly singleton_events: number;
  readonly below_threshold_events: number;
  readonly below_threshold_clusters: number;
  readonly coverage_ratio: number;
  readonly clusters: ErrorCluster[];
}

export interface UniqueSignature {
  readonly normalized_pattern: string;
  readonly total_count: number;
  readonly harnesses: ReadonlySet<string>;
  readonly project_buckets: ReadonlySet<string>;
  readonly distinct_signature_hashes: ReadonlySet<string>;
  readonly exemplar_counts: readonly (readonly [string, number])[];
  readonly word_tokens: readonly string[];
  readonly char_ngrams: readonly string[];
}

export function collapseWhitespace(text: string): string {
  return text.replace(WHITESPACE_RE, " ").trim();
}

export function sanitizeUntruncated(signature: string): string {
  let cleaned = collapseWhitespace(signature);
  if (!cleaned) return "";
  cleaned = redactCoreSecrets(cleaned);
  cleaned = redactLongTokens(cleaned);
  cleaned = redactHomePaths(cleaned);
  return collapseWhitespace(cleaned);
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 3) return text.slice(0, maxLength);
  return `${text.slice(0, maxLength - 3).trimEnd()}...`;
}

function lowercasePreservingPlaceholders(text: string): string {
  let lowered = text.toLowerCase();
  for (const [lowerToken, canonicalToken] of PLACEHOLDER_LOWER_MAP) {
    if (lowered.includes(lowerToken)) {
      lowered = lowered.replaceAll(lowerToken, canonicalToken);
    }
  }
  return lowered;
}

/** Redact sensitive data and canonicalize volatile error fields. */
export function normalizeSignature(signature: string): string {
  let cleaned = collapseWhitespace(signature);
  if (!cleaned) return "";
  cleaned = redactCoreSecrets(cleaned);
  cleaned = redactHomePaths(cleaned);
  cleaned = cleaned.replace(TEMP_PATH_RE, "<TMP>");
  cleaned = cleaned.replace(UUID_RE, "<UUID>");
  cleaned = redactOpaqueTokens(cleaned);
  cleaned = cleaned.replace(ISO_TS_RE, "<TS>");
  cleaned = cleaned.replace(DATE_RE, "<TS>");
  cleaned = cleaned.replace(TIME_RE, "<TS>");
  cleaned = cleaned.replace(IPV4_PORT_RE, "<IP>:<PORT>");
  cleaned = cleaned.replace(IPV4_RE, "<IP>");
  cleaned = cleaned.replace(WILDCARD_PORT_RE, "<IP>:<PORT>");
  cleaned = cleaned.replace(LOCALHOST_PORT_RE, "localhost:<PORT>");
  cleaned = cleaned.replace(PORT_WORD_RE, "$1<PORT>");
  cleaned = cleaned.replace(LINE_WORD_RE, "line <LINE>");
  cleaned = cleaned.replace(LINE_COLON_RE, ":<LINE>");
  cleaned = cleaned.replace(LINE_PAREN_RE, "(<LINE>)");
  cleaned = cleaned.replace(HEX_RE, "<HEX>");
  cleaned = redactLongTokens(cleaned);
  cleaned = cleaned.replace(UNIT_NUM_RE, "<NUM>");
  cleaned = cleaned.replace(PLAIN_NUM_RE, "<NUM>");
  cleaned = collapseWhitespace(cleaned);
  return lowercasePreservingPlaceholders(cleaned);
}

function charNgrams(word: string): string[] {
  const grams: string[] = [];
  const maxN = Math.min(CHAR_NGRAM_MAX, word.length);
  for (let n = CHAR_NGRAM_MIN; n <= maxN; n += 1) {
    for (let pos = 0; pos <= word.length - n; pos += 1) {
      grams.push(word.slice(pos, pos + n));
    }
  }
  return grams;
}

export function extractFeatures(
  normalized: string,
): readonly [readonly string[], readonly string[]] {
  const stripped = normalized.replace(PLACEHOLDER_STRIP_RE, " ").toLowerCase();
  const rawWords = stripped.match(WORD_TOKEN_RE) ?? [];
  let words = rawWords.filter((tok) => !DIGITS_ONLY_RE.test(tok));
  if (words.length === 0) {
    words = (normalized.match(PLACEHOLDER_STRIP_RE) ?? []).map((tok) =>
      tok.toLowerCase(),
    );
  }
  const ngrams: string[] = [];
  for (const word of words) {
    for (const gram of charNgrams(word)) {
      ngrams.push(gram);
    }
  }
  return [words, ngrams];
}

export function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function getOrCreateSet(
  map: Map<string, Set<string>>,
  key: string,
): Set<string> {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set<string>();
    map.set(key, set);
  }
  return set;
}

function getOrCreateCounter(
  map: Map<string, Map<string, number>>,
  key: string,
): Map<string, number> {
  let counter = map.get(key);
  if (counter === undefined) {
    counter = new Map<string, number>();
    map.set(key, counter);
  }
  return counter;
}

interface AggregatedState {
  readonly counts: Map<string, number>;
  readonly harnesses: Map<string, Set<string>>;
  readonly buckets: Map<string, Set<string>>;
  readonly sigHashes: Map<string, Set<string>>;
  readonly exemplars: Map<string, Map<string, number>>;
}

function recordSanitizedExemplar(
  rawSignature: string,
  normalized: string,
  count: number,
  state: AggregatedState,
): void {
  const sanitizedFull = sanitizeUntruncated(rawSignature);
  if (!sanitizedFull) return;
  const hash = createHash("sha256")
    .update(sanitizedFull, "utf8")
    .digest("hex")
    .slice(0, 16);
  getOrCreateSet(state.sigHashes, normalized).add(hash);
  const exemplar = truncateText(sanitizedFull, DEFAULT_MAX_EXEMPLAR_LEN);
  const counter = getOrCreateCounter(state.exemplars, normalized);
  counter.set(exemplar, (counter.get(exemplar) ?? 0) + count);
}

function ingestRecord(record: ErrorRecord, state: AggregatedState): number {
  const count = record.count ?? 1;
  if (count < 0) throw new Error("ErrorRecord.count must be >= 0");
  if (count === 0) return 0;
  const normalized = normalizeSignature(record.signature);
  if (!normalized) return 0;
  state.counts.set(normalized, (state.counts.get(normalized) ?? 0) + count);
  const harness = (record.harness ?? "").trim();
  if (harness) getOrCreateSet(state.harnesses, normalized).add(harness);
  const bucket = (record.project_bucket ?? "").trim();
  if (bucket) getOrCreateSet(state.buckets, normalized).add(bucket);
  recordSanitizedExemplar(record.signature, normalized, count, state);
  return count;
}

export function aggregateUniqueSignatures(
  records: readonly ErrorRecord[],
): readonly [UniqueSignature[], number] {
  const state: AggregatedState = {
    counts: new Map<string, number>(),
    harnesses: new Map<string, Set<string>>(),
    buckets: new Map<string, Set<string>>(),
    sigHashes: new Map<string, Set<string>>(),
    exemplars: new Map<string, Map<string, number>>(),
  };
  let totalEvents = 0;
  for (const record of records) {
    totalEvents += ingestRecord(record, state);
  }
  const orderedPatterns = Array.from(state.counts.keys()).sort(
    (a, b) =>
      state.counts.get(b)! - state.counts.get(a)! || compareCodePoints(a, b),
  );
  const entries: UniqueSignature[] = orderedPatterns.map((pat) => {
    const [wordTokens, ngrams] = extractFeatures(pat);
    const exMap = state.exemplars.get(pat);
    const orderedExemplars = exMap
      ? Array.from(exMap.entries()).sort(
          (a, b) => b[1] - a[1] || compareCodePoints(a[0], b[0]),
        )
      : [];
    return {
      normalized_pattern: pat,
      total_count: state.counts.get(pat)!,
      harnesses: state.harnesses.get(pat) ?? new Set<string>(),
      project_buckets: state.buckets.get(pat) ?? new Set<string>(),
      distinct_signature_hashes: state.sigHashes.get(pat) ?? new Set<string>(),
      exemplar_counts: orderedExemplars,
      word_tokens: wordTokens,
      char_ngrams: ngrams,
    };
  });
  return [entries, totalEvents];
}
