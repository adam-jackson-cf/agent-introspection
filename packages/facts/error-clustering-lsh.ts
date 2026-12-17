/**
 * Bit-exact 64-hash/16-band MinHash LSH and smooth TF-IDF cosine clustering.
 *
 * Parity port of the vectorization & LSH core of `src/agent_introspection/facts/error_clustering.py`.
 */

import { createHash } from "node:crypto";
import type { UniqueSignature } from "./error-clustering-normalize";

export const MINHASH_NUM_HASHES = 64;
export const MINHASH_NUM_BANDS = 16;
export const MINHASH_ROWS_PER_BAND = 4;

const MINHASH_PRIME = (1n << 61n) - 1n;
const WORD_TF_WEIGHT = 2.0;

function buildMinhashParams(
  numHashes: number,
): readonly (readonly [bigint, bigint])[] {
  const params: (readonly [bigint, bigint])[] = [];
  for (let index = 0; index < numHashes; index += 1) {
    const digest = createHash("sha256")
      .update(`agent-introspection:minhash:v1:${index}`, "utf8")
      .digest();
    const rawA = digest.readBigUInt64BE(0);
    const rawB = digest.readBigUInt64BE(8);
    const a = (rawA % (MINHASH_PRIME - 1n)) + 1n;
    const b = rawB % MINHASH_PRIME;
    params.push([a, b]);
  }
  return params;
}

const MINHASH_PARAMS = buildMinhashParams(MINHASH_NUM_HASHES);

function countItems(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

function featureCounts(entry: UniqueSignature): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [word, freq] of countItems(entry.word_tokens)) {
    counts.set(`w:${word}`, WORD_TF_WEIGHT * (1.0 + Math.log(freq)));
  }
  for (const [gram, freq] of countItems(entry.char_ngrams)) {
    counts.set(`c:${gram}`, 1.0 + Math.log(freq));
  }
  return counts;
}

export function buildTfidfVectors(
  signatures: readonly UniqueSignature[],
): ReadonlyMap<string, number>[] {
  const numDocs = signatures.length;
  if (numDocs === 0) return [];
  const tfMaps = signatures.map((sig) => featureCounts(sig));
  const docFreq = new Map<string, number>();
  for (const tfMap of tfMaps) {
    for (const term of tfMap.keys()) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [term, df] of docFreq.entries()) {
    idf.set(term, Math.log((numDocs + 1.0) / (df + 1.0)) + 1.0);
  }
  const vectors: ReadonlyMap<string, number>[] = [];
  for (const tfMap of tfMaps) {
    const weighted = new Map<string, number>();
    let sumSq = 0;
    for (const [term, tf] of tfMap.entries()) {
      const val = tf * idf.get(term)!;
      weighted.set(term, val);
      sumSq += val * val;
    }
    const norm = Math.sqrt(sumSq);
    if (norm > 0.0) {
      const normalized = new Map<string, number>();
      for (const [term, val] of weighted.entries()) {
        normalized.set(term, val / norm);
      }
      vectors.push(normalized);
    } else {
      vectors.push(new Map<string, number>());
    }
  }
  return vectors;
}

export function cosineSimilarity(
  vecA: ReadonlyMap<string, number>,
  vecB: ReadonlyMap<string, number>,
): number {
  if (vecA.size === 0 || vecB.size === 0) return 0.0;
  const [small, large] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
  let score = 0.0;
  for (const [term, val] of small.entries()) {
    const other = large.get(term);
    if (other !== undefined) score += val * other;
  }
  return Math.min(1.0, Math.max(0.0, score));
}

function stableHash64(text: string): bigint {
  const digest = createHash("sha256").update(text, "utf8").digest();
  return digest.readBigUInt64BE(0) % MINHASH_PRIME;
}

export function minhashSignature(
  features: Iterable<string>,
  hashCache: Map<string, bigint>,
): readonly bigint[] {
  const hashed: bigint[] = [];
  for (const feature of features) {
    let cached = hashCache.get(feature);
    if (cached === undefined) {
      cached = stableHash64(feature);
      hashCache.set(feature, cached);
    }
    hashed.push(cached);
  }
  if (hashed.length === 0) {
    return Array.from({ length: MINHASH_NUM_HASHES }, () => 0n);
  }
  const sig: bigint[] = [];
  for (const [a, b] of MINHASH_PARAMS) {
    let minVal = (a * hashed[0]! + b) % MINHASH_PRIME;
    for (let i = 1; i < hashed.length; i += 1) {
      const val = (a * hashed[i]! + b) % MINHASH_PRIME;
      if (val < minVal) minVal = val;
    }
    sig.push(minVal);
  }
  return sig;
}

function minhashBands(signature: readonly bigint[]): string[] {
  const bands: string[] = [];
  for (let band = 0; band < MINHASH_NUM_BANDS; band += 1) {
    const start = band * MINHASH_ROWS_PER_BAND;
    const end = start + MINHASH_ROWS_PER_BAND;
    bands.push(signature.slice(start, end).join(","));
  }
  return bands;
}

function findBestCandidate(
  vector: ReadonlyMap<string, number>,
  candidateCids: ReadonlySet<number>,
  vectors: readonly ReadonlyMap<string, number>[],
  medoids: readonly number[],
  similarityThreshold: number,
): number {
  let bestCid = -1;
  let bestSim = -1.0;
  const sortedCids = Array.from(candidateCids).sort((a, b) => a - b);
  for (const cid of sortedCids) {
    const sim = cosineSimilarity(vector, vectors[medoids[cid]!]!);
    if (sim >= similarityThreshold && sim > bestSim) {
      bestSim = sim;
      bestCid = cid;
    }
  }
  return bestCid;
}

export function assignClusters(
  vectors: readonly ReadonlyMap<string, number>[],
  minhashes: readonly (readonly bigint[])[],
  similarityThreshold: number,
): number[][] {
  const clusters: number[][] = [];
  const medoids: number[] = [];
  const bandBuckets: Map<string, Set<number>>[] = Array.from(
    { length: MINHASH_NUM_BANDS },
    () => new Map<string, Set<number>>(),
  );

  for (let idx = 0; idx < vectors.length; idx += 1) {
    const vector = vectors[idx]!;
    const bands = minhashBands(minhashes[idx]!);
    const candidateCids = new Set<number>();
    for (let bandIdx = 0; bandIdx < bands.length; bandIdx += 1) {
      const bucket = bandBuckets[bandIdx]!.get(bands[bandIdx]!);
      if (bucket !== undefined) {
        for (const cid of bucket) candidateCids.add(cid);
      }
    }

    let bestCid = findBestCandidate(
      vector,
      candidateCids,
      vectors,
      medoids,
      similarityThreshold,
    );
    if (bestCid < 0) {
      bestCid = clusters.length;
      clusters.push([idx]);
      medoids.push(idx);
    } else {
      clusters[bestCid]!.push(idx);
    }

    for (let bandIdx = 0; bandIdx < bands.length; bandIdx += 1) {
      const key = bands[bandIdx]!;
      const map = bandBuckets[bandIdx]!;
      let bucket = map.get(key);
      if (bucket === undefined) {
        bucket = new Set<number>();
        map.set(key, bucket);
      }
      bucket.add(bestCid);
    }
  }
  return clusters;
}
