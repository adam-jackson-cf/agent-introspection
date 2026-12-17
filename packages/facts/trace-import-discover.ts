/**
 * Local trace file scanning, mtime eligibility filtering, and discovery reports.
 *
 * Parity port of discovery functions in
 * `src/agent_introspection/facts/trace_import.py`.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { SUPPORTED_HARNESSES, formatTsNs } from "./trace-import-rows";
import { sanitizeDisplayPath } from "./trace-import-sanitize";
import {
  DEFAULT_DAYS,
  SCHEMA_VERSION,
  dedupPaths,
  resolveHarnessRoots,
  resolveWindow,
  type ImportOptions,
} from "./trace-import-sources";

const MTIME_PAD_SECONDS = 86_400;

export interface HarnessRootReport {
  readonly path: string;
  readonly origin: "agreed" | "default";
  readonly exists: boolean;
  readonly files: number;
  readonly eligible_files: number;
  readonly size_mb: number;
  readonly earliest_mtime: string | null;
  readonly latest_mtime: string | null;
}

export interface HarnessDiscoverReport {
  readonly harness: string;
  readonly roots: HarnessRootReport[];
  readonly total_files: number;
  readonly eligible_files: number;
  readonly size_mb: number;
  readonly earliest_mtime: string | null;
  readonly latest_mtime: string | null;
}

export interface DiscoverReport {
  readonly schema_version: string;
  readonly mode: "discover";
  readonly window: {
    readonly days: number | null;
    readonly since: string | null;
    readonly until: string | null;
    readonly max_files_per_harness: number;
  };
  readonly harnesses: HarnessDiscoverReport[];
  readonly totals: {
    readonly files: number;
    readonly eligible_files: number;
    readonly size_mb: number;
  };
}

export interface EligibleResult {
  readonly selected: string[];
  readonly totalBytes: number;
  readonly minMtimeSec: number | null;
  readonly maxMtimeSec: number | null;
}

function safeIsFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function matchesHarnessFile(harness: string, filePath: string): boolean {
  if (!safeIsFile(filePath)) return false;
  const name = basename(filePath);
  if (harness === "antigravity-cli") return name === "transcript.jsonl";
  if (harness === "oh-my-pi" && name === "changes.jsonl") return false;
  const ext = extname(filePath).toLowerCase();
  return ext === ".jsonl" || ext === ".ndjson";
}

function collectAgyFast(root: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  const fast: string[] = [];
  for (const name of entries) {
    const a = join(root, name, ".system_generated", "logs", "transcript.jsonl");
    const b = join(root, name, "transcript.jsonl");
    if (safeIsFile(a)) fast.push(a);
    if (safeIsFile(b)) fast.push(b);
  }
  return dedupPaths([...fast].sort());
}

function walkMatchingFiles(harness: string, dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMatchingFiles(harness, full, out);
    } else if (entry.isFile() && matchesHarnessFile(harness, full)) {
      out.push(full);
    }
  }
}

export function collectRootFiles(harness: string, root: string): string[] {
  if (!existsSync(root)) return [];
  let st;
  try {
    st = statSync(root);
  } catch {
    return [];
  }
  if (st.isFile()) return matchesHarnessFile(harness, root) ? [root] : [];
  if (!st.isDirectory()) return [];
  if (harness === "antigravity-cli") {
    const fast = collectAgyFast(root);
    if (fast.length > 0) return fast;
  }
  const found: string[] = [];
  walkMatchingFiles(harness, root, found);
  return [...found].sort();
}

export function eligibleFiles(
  files: readonly string[],
  sinceNs: bigint | null,
  maxFiles: number,
): EligibleResult {
  let minMtime: number | null = null;
  let maxMtime: number | null = null;
  let totalBytes = 0;
  const cutoffSec =
    sinceNs !== null
      ? Number(sinceNs) / 1_000_000_000.0 - MTIME_PAD_SECONDS
      : null;
  const eligible: { mtimeSec: number; path: string }[] = [];
  for (const filePath of files) {
    let st;
    try {
      st = statSync(filePath);
    } catch {
      continue;
    }
    const mtimeSec = st.mtimeMs / 1000.0;
    totalBytes += st.size;
    minMtime = minMtime === null ? mtimeSec : Math.min(minMtime, mtimeSec);
    maxMtime = maxMtime === null ? mtimeSec : Math.max(maxMtime, mtimeSec);
    if (cutoffSec === null || mtimeSec >= cutoffSec) {
      eligible.push({ mtimeSec, path: filePath });
    }
  }
  const sorted = [...eligible].sort((a, b) =>
    a.mtimeSec !== b.mtimeSec
      ? b.mtimeSec - a.mtimeSec
      : a.path < b.path
        ? -1
        : a.path > b.path
          ? 1
          : 0,
  );
  const selected =
    maxFiles > 0
      ? sorted.slice(0, maxFiles).map((item) => item.path)
      : sorted.map((item) => item.path);
  return {
    selected,
    totalBytes,
    minMtimeSec: minMtime,
    maxMtimeSec: maxMtime,
  };
}

function fmtEpochIso(epochSec: number | null): string | null {
  if (epochSec === null) return null;
  const dt = new Date(Math.floor(epochSec) * 1000);
  return `${dt.toISOString().slice(0, 19)}Z`;
}

function roundMb(bytes: number): number {
  return Math.round((bytes / 1_048_576.0) * 100) / 100;
}

function discoverHarness(
  harness: string,
  options: ImportOptions,
  sinceNs: bigint | null,
): [HarnessDiscoverReport, number, number, number] {
  const maxFiles = options.maxFilesPerHarness ?? 0;
  const rootsOut: HarnessRootReport[] = [];
  const hFiles: string[] = [];
  for (const [root, origin] of resolveHarnessRoots(harness, options)) {
    const found = collectRootFiles(harness, root);
    const elig = eligibleFiles(found, sinceNs, maxFiles);
    hFiles.push(...found);
    rootsOut.push({
      path: sanitizeDisplayPath(root, 240),
      origin,
      exists: existsSync(root),
      files: found.length,
      eligible_files: elig.selected.length,
      size_mb: roundMb(elig.totalBytes),
      earliest_mtime: fmtEpochIso(elig.minMtimeSec),
      latest_mtime: fmtEpochIso(elig.maxMtimeSec),
    });
  }
  const allElig = eligibleFiles(dedupPaths(hFiles), sinceNs, maxFiles);
  const entry: HarnessDiscoverReport = {
    harness,
    roots: rootsOut,
    total_files: hFiles.length,
    eligible_files: allElig.selected.length,
    size_mb: roundMb(allElig.totalBytes),
    earliest_mtime: fmtEpochIso(allElig.minMtimeSec),
    latest_mtime: fmtEpochIso(allElig.maxMtimeSec),
  };
  return [entry, hFiles.length, allElig.selected.length, allElig.totalBytes];
}

export function discoverTraces(options: ImportOptions = {}): DiscoverReport {
  const [sinceNs, untilNs] = resolveWindow(options);
  const harnesses = options.harnesses ?? SUPPORTED_HARNESSES;
  const days = options.days === undefined ? DEFAULT_DAYS : options.days;
  const harnessesOut: HarnessDiscoverReport[] = [];
  let totalFiles = 0;
  let totalEligible = 0;
  let totalBytes = 0;
  for (const harness of harnesses) {
    const [entry, hCount, hElig, hBytes] = discoverHarness(
      harness,
      options,
      sinceNs,
    );
    harnessesOut.push(entry);
    totalFiles += hCount;
    totalEligible += hElig;
    totalBytes += hBytes;
  }
  return {
    schema_version: SCHEMA_VERSION,
    mode: "discover",
    window: {
      days,
      since: sinceNs !== null ? formatTsNs(sinceNs) : null,
      until: untilNs !== null ? formatTsNs(untilNs) : null,
      max_files_per_harness: options.maxFilesPerHarness ?? 0,
    },
    harnesses: harnessesOut,
    totals: {
      files: totalFiles,
      eligible_files: totalEligible,
      size_mb: roundMb(totalBytes),
    },
  };
}

export const discoverSources = discoverTraces;
