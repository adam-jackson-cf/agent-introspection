/**
 * Rolling 90-day git co-change window and forgotten-sibling detection.
 *
 * Exact TypeScript port of `src/agent_introspection/diagnosis/git_cochange.py`.
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import { roundHalfEven, splitLines } from "./ast-metrics-types";

export const COCHANGE_WINDOW_DAYS = 90;
export const COCHANGE_WINDOW_SECONDS = COCHANGE_WINDOW_DAYS * 86_400;
export const COCHANGE_MIN_SUPPORT = 3;
export const COCHANGE_MIN_CONFIDENCE = 0.5;
export const MAX_COCHANGE_FILES_PER_COMMIT = 30;

export interface CochangeCommit {
  readonly sha: string;
  readonly commit_ts: number;
  readonly files: readonly string[];
}

export type CochangeEdge = readonly [string, number, number];
export type CochangeGraph = Record<string, readonly CochangeEdge[]>;

export interface ForgottenSibling {
  readonly file_path: string;
  readonly omitted_sibling: string;
  readonly confidence: number;
  readonly support: number;
}

export interface CommitHeaderLike {
  readonly commit_epoch: number;
}

export interface GitRunResult {
  readonly returncode: number;
  readonly stdout: string;
}

export type GitRunner = (
  repoPath: string,
  args: readonly string[],
) => GitRunResult;

const COMMIT_PREFIX = "__COMMIT__";
const INT_RE = /^[+-]?\d+$/;

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePath(raw: string): string {
  let cleaned = raw.trim().replaceAll("\\", "/");
  while (cleaned.startsWith("./")) cleaned = cleaned.slice(2);
  return cleaned.replace(/^\/+/, "");
}

function formatUtcIso(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function parseCochangeHeader(
  line: string,
): readonly [string, number] | null {
  const rest = line.slice(COMMIT_PREFIX.length);
  const sep = rest.indexOf("\x1f");
  if (sep < 0) return null;
  const tsText = rest.slice(sep + 1).trim();
  if (!INT_RE.test(tsText)) return null;
  const ts = Number.parseInt(tsText, 10);
  return Number.isSafeInteger(ts) ? [rest.slice(0, sep).trim(), ts] : null;
}

export function parseCochangeLog(stdout: string): CochangeCommit[] {
  const commits: CochangeCommit[] = [];
  let sha: string | null = null;
  let ts = 0;
  let files = new Set<string>();
  const flush = (): void => {
    if (sha === null) return;
    commits.push({
      sha,
      commit_ts: ts,
      files: [...files].sort(compareCodePoints),
    });
  };
  for (const rawLine of splitLines(stdout)) {
    if (rawLine.startsWith(COMMIT_PREFIX)) {
      flush();
      const parsed = parseCochangeHeader(rawLine);
      sha = parsed ? parsed[0] : null;
      ts = parsed ? parsed[1] : 0;
      files = new Set<string>();
      continue;
    }
    const path = rawLine.trim();
    if (path && sha !== null) files.add(normalizePath(path));
  }
  flush();
  return commits;
}

function reverseCopy<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item !== undefined) out.push(item);
  }
  return out;
}

export function fetchCochangeHistory(
  repoPath: string,
  headers: readonly CommitHeaderLike[],
  runGit: GitRunner,
): CochangeCommit[] {
  if (headers.length === 0) return [];
  let minTs = headers[0]?.commit_epoch ?? 0;
  let maxTs = minTs;
  for (const h of headers) {
    if (h.commit_epoch < minTs) minTs = h.commit_epoch;
    if (h.commit_epoch > maxTs) maxTs = h.commit_epoch;
  }
  const res = runGit(repoPath, [
    "log",
    "--no-merges",
    "--name-only",
    "--format=__COMMIT__%H%x1f%ct",
    `--since=${formatUtcIso(minTs - COCHANGE_WINDOW_SECONDS)}`,
    `--until=${formatUtcIso(maxTs)}`,
  ]);
  return res.returncode === 0 ? reverseCopy(parseCochangeLog(res.stdout)) : [];
}

function updateCounter(
  map: Map<string, number>,
  key: string,
  delta: number,
): void {
  const updated = (map.get(key) ?? 0) + delta;
  if (updated > 0) {
    map.set(key, updated);
  } else {
    map.delete(key);
  }
}

export class CochangeWindow {
  private readonly history: readonly CochangeCommit[];
  private readonly historyPos: ReadonlyMap<string, number>;
  private cursor = 0;
  private entries: CochangeCommit[] = [];
  private head = 0;
  private readonly fileCounts = new Map<string, number>();
  private readonly pairCounts = new Map<string, number>();

  constructor(history: readonly CochangeCommit[]) {
    this.history = history;
    const pos = new Map<string, number>();
    for (let idx = 0; idx < history.length; idx += 1) {
      const entry = history[idx];
      if (entry) pos.set(entry.sha, idx);
    }
    this.historyPos = pos;
  }

  private applyFiles(files: readonly string[], delta: number): void {
    if (files.length === 0 || files.length > MAX_COCHANGE_FILES_PER_COMMIT) {
      return;
    }
    for (const path of files) {
      updateCounter(this.fileCounts, path, delta);
    }
    for (let i = 0; i < files.length; i += 1) {
      const left = files[i] ?? "";
      for (let j = i + 1; j < files.length; j += 1) {
        const right = files[j] ?? "";
        updateCounter(this.pairCounts, `${left}\0${right}`, delta);
      }
    }
  }

  private shouldStop(
    entry: CochangeCommit,
    endIdx: number | null,
    commitEpoch: number,
    stopSha: string | null,
  ): boolean {
    if (endIdx !== null) return this.cursor >= endIdx;
    return entry.commit_ts > commitEpoch || entry.sha === stopSha;
  }

  private pushUntil(
    endIdx: number | null,
    commitEpoch: number,
    cutoffTs: number,
    stopSha: string | null,
  ): void {
    while (this.cursor < this.history.length) {
      const entry = this.history[this.cursor];
      if (!entry || this.shouldStop(entry, endIdx, commitEpoch, stopSha)) {
        break;
      }
      this.cursor += 1;
      if (entry.commit_ts >= cutoffTs) {
        this.entries.push(entry);
        this.applyFiles(entry.files, 1);
      }
    }
  }

  private evictBefore(cutoffTs: number): void {
    while (this.head < this.entries.length) {
      const oldest = this.entries[this.head];
      if (!oldest || oldest.commit_ts >= cutoffTs) break;
      this.head += 1;
      this.applyFiles(oldest.files, -1);
    }
    if (this.head > 64 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  advanceBefore(sha: string, commitEpoch: number): void {
    const cutoffTs = commitEpoch - COCHANGE_WINDOW_SECONDS;
    const endIdx = this.historyPos.get(sha) ?? null;
    this.pushUntil(endIdx, commitEpoch, cutoffTs, sha);
    this.evictBefore(cutoffTs);
  }

  advanceThrough(sha: string, commitEpoch: number): void {
    const cutoffTs = commitEpoch - COCHANGE_WINDOW_SECONDS;
    const targetIdx = this.historyPos.get(sha);
    const endIdx = targetIdx !== undefined ? targetIdx + 1 : null;
    this.pushUntil(endIdx, commitEpoch, cutoffTs, null);
    this.evictBefore(cutoffTs);
  }

  private appendEdge(
    edgesByFile: Map<string, CochangeEdge[]>,
    src: string,
    dst: string,
    support: number,
  ): void {
    const denom = this.fileCounts.get(src) ?? 0;
    if (!denom) return;
    const confidence = support / denom;
    if (confidence < COCHANGE_MIN_CONFIDENCE) return;
    const list = edgesByFile.get(src) ?? [];
    list.push([dst, roundHalfEven(confidence, 4), support]);
    edgesByFile.set(src, list);
  }

  buildGraph(): CochangeGraph {
    const edgesByFile = new Map<string, CochangeEdge[]>();
    for (const [pairKey, support] of this.pairCounts.entries()) {
      if (support < COCHANGE_MIN_SUPPORT) continue;
      const sep = pairKey.indexOf("\0");
      const left = pairKey.slice(0, sep);
      const right = pairKey.slice(sep + 1);
      this.appendEdge(edgesByFile, left, right, support);
      this.appendEdge(edgesByFile, right, left, support);
    }
    const graph: Record<string, readonly CochangeEdge[]> = {};
    const sortedSrcs = [...edgesByFile.keys()].sort(compareCodePoints);
    for (const src of sortedSrcs) {
      const targets = edgesByFile.get(src) ?? [];
      graph[src] = [...targets].sort(
        (a, b) => b[1] - a[1] || b[2] - a[2] || compareCodePoints(a[0], b[0]),
      );
    }
    return graph;
  }
}

function recordOmitted(
  filePath: string,
  edges: readonly CochangeEdge[],
  touched: ReadonlySet<string>,
  best: Map<string, readonly [number, number, string]>,
): void {
  for (const [sibling, confidence, support] of edges) {
    const normSib = normalizePath(sibling);
    if (touched.has(normSib)) continue;
    const conf = roundHalfEven(Number(confidence), 4);
    const sup = Math.trunc(support);
    const prev = best.get(normSib);
    if (
      prev === undefined ||
      conf > prev[0] ||
      (conf === prev[0] && sup > prev[1])
    ) {
      best.set(normSib, [conf, sup, filePath]);
    }
  }
}

export function detectForgottenSiblings(
  touchedFiles: readonly string[],
  graph: Readonly<Record<string, readonly CochangeEdge[]>>,
): ForgottenSibling[] {
  const touched = new Set<string>();
  for (const raw of touchedFiles) {
    if (raw) touched.add(normalizePath(raw));
  }
  const best = new Map<string, readonly [number, number, string]>();
  for (const filePath of [...touched].sort(compareCodePoints)) {
    const edges = graph[filePath];
    if (edges) recordOmitted(filePath, edges, touched, best);
  }
  const ranked = [...best.entries()].sort(
    (a, b) =>
      b[1][0] - a[1][0] || b[1][1] - a[1][1] || compareCodePoints(a[0], b[0]),
  );
  return ranked.map(([omitted, [confidence, support, triggeredBy]]) => ({
    file_path: triggeredBy,
    omitted_sibling: omitted,
    confidence,
    support,
  }));
}
