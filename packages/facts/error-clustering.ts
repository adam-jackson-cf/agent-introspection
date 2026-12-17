/**
 * Recurring tool-error clustering and summary builder.
 *
 * Exact TypeScript port of `src/agent_introspection/facts/error_clustering.py`.
 */

import { createHash } from "node:crypto";
import {
  assignClusters,
  buildTfidfVectors,
  minhashSignature,
} from "./error-clustering-lsh";
import {
  DEFAULT_MAX_CLUSTERS,
  DEFAULT_MIN_CLUSTER_COUNT,
  DEFAULT_SIMILARITY_THRESHOLD,
  MAX_SAMPLE_SIGNATURES,
  MAX_TOP_TERMS,
  STOP_WORDS,
  aggregateUniqueSignatures,
  compareCodePoints,
  type ErrorCluster,
  type ErrorClusterSummary,
  type ErrorRecord,
  type UniqueSignature,
} from "./error-clustering-normalize";

export {
  MINHASH_NUM_BANDS,
  MINHASH_NUM_HASHES,
  MINHASH_ROWS_PER_BAND,
} from "./error-clustering-lsh";
export {
  DEFAULT_MAX_CLUSTERS,
  DEFAULT_MAX_EXEMPLAR_LEN,
  DEFAULT_MIN_CLUSTER_COUNT,
  DEFAULT_SIMILARITY_THRESHOLD,
  MAX_SAMPLE_SIGNATURES,
  MAX_TOP_TERMS,
  normalizeSignature,
  type ErrorCluster,
  type ErrorClusterSummary,
  type ErrorRecord,
} from "./error-clustering-normalize";

export interface SummarizeErrorClustersOptions {
  readonly similarityThreshold?: number | undefined;
  readonly minClusterCount?: number | undefined;
  readonly maxClusters?: number | undefined;
}

function roundHalfEven(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    Math.abs(diff - 0.5) < 1e-12
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  return rounded / factor;
}

function validateClusteringParams(
  similarityThreshold: number,
  minClusterCount: number,
): void {
  if (
    !Number.isFinite(similarityThreshold) ||
    similarityThreshold <= 0.0 ||
    similarityThreshold > 1.0
  ) {
    throw new Error(
      "similarity_threshold must be a finite float in (0.0, 1.0]",
    );
  }
  if (minClusterCount < 1) {
    throw new Error("min_cluster_count must be >= 1");
  }
}

function topClusterTerms(
  memberIndices: readonly number[],
  signatures: readonly UniqueSignature[],
  vectors: readonly ReadonlyMap<string, number>[],
): string[] {
  const termWeights = new Map<string, number>();
  let totalWeight = 0;
  for (const idx of memberIndices) {
    const weight = signatures[idx]!.total_count;
    totalWeight += weight;
    for (const [feature, value] of vectors[idx]!.entries()) {
      if (feature.startsWith("w:")) {
        const term = feature.slice(2);
        termWeights.set(term, (termWeights.get(term) ?? 0) + weight * value);
      }
    }
  }
  if (totalWeight <= 0 || termWeights.size === 0) return [];
  const nonStop = Array.from(termWeights.entries()).filter(
    ([term]) => !STOP_WORDS.has(term),
  );
  const rankedSource =
    nonStop.length > 0 ? nonStop : Array.from(termWeights.entries());
  const ranked = [...rankedSource].sort(
    (a, b) => b[1] - a[1] || compareCodePoints(a[0], b[0]),
  );
  return ranked.slice(0, MAX_TOP_TERMS).map(([term]) => term);
}

function buildErrorCluster(
  memberIndices: readonly number[],
  signatures: readonly UniqueSignature[],
  vectors: readonly ReadonlyMap<string, number>[],
): ErrorCluster {
  const medoid = signatures[memberIndices[0]!]!;
  const normalizedPattern = medoid.normalized_pattern;
  const digest = createHash("sha256")
    .update(normalizedPattern, "utf8")
    .digest("hex")
    .slice(0, 12);

  let totalCount = 0;
  const harnesses = new Set<string>();
  const projectBuckets = new Set<string>();
  const distinctHashes = new Set<string>();
  const mergedExemplars = new Map<string, number>();

  for (const idx of memberIndices) {
    const member = signatures[idx]!;
    totalCount += member.total_count;
    for (const h of member.harnesses) harnesses.add(h);
    for (const b of member.project_buckets) projectBuckets.add(b);
    for (const h of member.distinct_signature_hashes) distinctHashes.add(h);
    for (const [sample, sampleCount] of member.exemplar_counts) {
      mergedExemplars.set(
        sample,
        (mergedExemplars.get(sample) ?? 0) + sampleCount,
      );
    }
  }

  const orderedSamples = Array.from(mergedExemplars.entries()).sort(
    (a, b) => b[1] - a[1] || compareCodePoints(a[0], b[0]),
  );
  const exemplar = orderedSamples[0]?.[0] ?? "";
  const sampleSignatures = orderedSamples
    .slice(0, MAX_SAMPLE_SIGNATURES)
    .map(([sample]) => sample);

  return {
    cluster_id: `err_${digest}`,
    exemplar,
    normalized_pattern: normalizedPattern,
    total_count: totalCount,
    unique_signatures: distinctHashes.size,
    harnesses: Array.from(harnesses).sort(compareCodePoints),
    project_buckets: Array.from(projectBuckets).sort(compareCodePoints),
    top_terms: topClusterTerms(memberIndices, signatures, vectors),
    sample_signatures: sampleSignatures,
  };
}

interface ClusterTotals {
  readonly clusters: ErrorCluster[];
  readonly totalEvents: number;
  readonly singletonEvents: number;
  readonly belowThresholdEvents: number;
  readonly belowThresholdClusters: number;
}

function clusterWithTotals(
  records: readonly ErrorRecord[],
  similarityThreshold: number,
  minClusterCount: number,
): ClusterTotals {
  validateClusteringParams(similarityThreshold, minClusterCount);
  const [signatures, totalEvents] = aggregateUniqueSignatures(records);
  if (signatures.length === 0) {
    return {
      clusters: [],
      totalEvents: 0,
      singletonEvents: 0,
      belowThresholdEvents: 0,
      belowThresholdClusters: 0,
    };
  }
  const vectors = buildTfidfVectors(signatures);
  const hashCache = new Map<string, bigint>();
  const minhashes = vectors.map((vec) =>
    minhashSignature(vec.keys(), hashCache),
  );
  const rawClusters = assignClusters(vectors, minhashes, similarityThreshold);
  const built = rawClusters.map((memberIndices) =>
    buildErrorCluster(memberIndices, signatures, vectors),
  );
  const singletonEvents = built
    .filter((c) => c.total_count === 1)
    .reduce((acc, c) => acc + c.total_count, 0);
  const belowThreshold = built.filter(
    (c) => c.total_count > 1 && c.total_count < minClusterCount,
  );
  const belowThresholdEvents = belowThreshold.reduce(
    (acc, c) => acc + c.total_count,
    0,
  );
  const filtered = built
    .filter((c) => c.total_count >= minClusterCount)
    .sort(
      (a, b) =>
        b.total_count - a.total_count ||
        b.unique_signatures - a.unique_signatures ||
        compareCodePoints(a.normalized_pattern, b.normalized_pattern) ||
        compareCodePoints(a.cluster_id, b.cluster_id),
    );
  return {
    clusters: filtered,
    totalEvents,
    singletonEvents,
    belowThresholdEvents,
    belowThresholdClusters: belowThreshold.length,
  };
}

/** Build a JSON-serializable summary of recurring error clusters and coverage. */
export function summarizeErrorClusters(
  records: readonly ErrorRecord[],
  options: SummarizeErrorClustersOptions = {},
): ErrorClusterSummary {
  const similarityThreshold =
    options.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const minClusterCount = options.minClusterCount ?? DEFAULT_MIN_CLUSTER_COUNT;
  const maxClusters = options.maxClusters ?? DEFAULT_MAX_CLUSTERS;
  if (maxClusters < 1) {
    throw new Error("max_clusters must be >= 1");
  }
  const {
    clusters,
    totalEvents,
    singletonEvents,
    belowThresholdEvents,
    belowThresholdClusters,
  } = clusterWithTotals(records, similarityThreshold, minClusterCount);
  const clusteredEvents = clusters.reduce((acc, c) => acc + c.total_count, 0);
  const coverageRatio =
    totalEvents > 0 ? roundHalfEven(clusteredEvents / totalEvents, 4) : 0.0;
  return {
    total_events: totalEvents,
    clustered_events: clusteredEvents,
    singleton_events: singletonEvents,
    below_threshold_events: belowThresholdEvents,
    below_threshold_clusters: belowThresholdClusters,
    coverage_ratio: coverageRatio,
    clusters: clusters.slice(0, maxClusters),
  };
}
