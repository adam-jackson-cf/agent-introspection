/**
 * Local CC/OMP session JSONL metadata bridge (AE-01/AE-03/AE-10, P5-safe).
 */

import { readFileSync } from "node:fs";
import {
  captureSessionId,
  ingestSessionRow,
  sessionRowWindow,
  type SessionMetaAccumulator,
} from "./bridges-session-ingest";
import {
  expandSourcePaths,
  fileStem,
  isRecord,
  parseEpochBounds,
  sanitizeMetaStr,
  sourceStatus,
  type BridgeSourceStatus,
  type ByteDistribution,
  type EpochBounds,
  type TimeWindowOptions,
} from "./bridges-shared";
import { compareCodePoints } from "./fault-linkage-time";

export interface SessionFileChurn {
  readonly path_basename: string;
  readonly path_hash: string;
  readonly edit_count: number;
  readonly repeat_edits: number;
}

export interface SessionUncommittedEditChurn {
  readonly total_edits: number;
  readonly repeated_edit_count: number;
  readonly distinct_files: number;
  readonly files: readonly SessionFileChurn[];
}

export interface SessionMetadataEntry {
  readonly session_id: string;
  readonly tool_output_bytes: ByteDistribution;
  readonly terminal_interrupt_count: number;
  readonly uncommitted_edit_churn: SessionUncommittedEditChurn;
}

export interface SessionJsonlAggregate {
  readonly tool_output_bytes: ByteDistribution;
  readonly terminal_interrupt_count: number;
  readonly total_edits: number;
  readonly repeated_edit_count: number;
}

export interface SessionJsonlBridgeResult {
  readonly bridge: "session_jsonl";
  readonly anchor: "AE-01/AE-03/AE-10";
  readonly harness: string;
  readonly status: BridgeSourceStatus;
  readonly sources_requested: number;
  readonly sources_found: number;
  readonly sources_missing: number;
  readonly malformed_rows: number;
  readonly rows_outside_window: number;
  readonly untimestamped_rows: number;
  readonly session_count: number;
  readonly sessions: readonly SessionMetadataEntry[];
  readonly aggregate: SessionJsonlAggregate;
}

export interface ReadSessionJsonlOptions extends TimeWindowOptions {
  readonly harness: string;
}

const HARNESS_ALIASES: Readonly<Record<string, string>> = {
  cc: "claude-code",
  claude: "claude-code",
  "claude-code": "claude-code",
  claude_code: "claude-code",
  omp: "oh-my-pi",
  "oh-my-pi": "oh-my-pi",
  oh_my_pi: "oh-my-pi",
};
const SESSION_SUFFIXES: ReadonlySet<string> = new Set([".jsonl", ".ndjson"]);

function percentile(sortedVals: readonly number[], pct: number): number {
  if (sortedVals.length === 0) return 0;
  const idx = Math.ceil((pct / 100.0) * sortedVals.length) - 1;
  return sortedVals[Math.max(0, Math.min(idx, sortedVals.length - 1))]!;
}

function summarizeByteDist(samples: readonly number[]): ByteDistribution {
  if (samples.length === 0) {
    return {
      count: 0,
      total_bytes: 0,
      min_bytes: 0,
      p50_bytes: 0,
      p95_bytes: 0,
      max_bytes: 0,
    };
  }
  const ordered = [...samples].sort((a, b) => a - b);
  let total = 0;
  for (const val of ordered) total += val;
  return {
    count: ordered.length,
    total_bytes: total,
    min_bytes: ordered[0]!,
    p50_bytes: percentile(ordered, 50.0),
    p95_bytes: percentile(ordered, 95.0),
    max_bytes: ordered[ordered.length - 1]!,
  };
}

function finalizeSessionAcc(
  acc: SessionMetaAccumulator,
  fallbackId: string,
): SessionMetadataEntry {
  const ordered = [...acc.pathEdits.values()].sort(
    (a, b) =>
      Math.max(0, b.count - 1) - Math.max(0, a.count - 1) ||
      compareCodePoints(a.basename, b.basename) ||
      compareCodePoints(a.digest, b.digest),
  );
  let totalEdits = 0;
  let repeatedEdits = 0;
  const files: SessionFileChurn[] = ordered.map((entry) => {
    const repeat = Math.max(0, entry.count - 1);
    totalEdits += entry.count;
    repeatedEdits += repeat;
    return {
      path_basename: entry.basename,
      path_hash: entry.digest,
      edit_count: entry.count,
      repeat_edits: repeat,
    };
  });
  return {
    session_id:
      acc.sessionId || sanitizeMetaStr(fallbackId, { defaultValue: "unknown" }),
    tool_output_bytes: summarizeByteDist(acc.outputBytes),
    terminal_interrupt_count: acc.interruptCount,
    uncommitted_edit_churn: {
      total_edits: totalEdits,
      repeated_edit_count: repeatedEdits,
      distinct_files: files.length,
      files,
    },
  };
}

function processSessionFile(
  filePath: string,
  bounds: EpochBounds,
): {
  readonly acc: SessionMetaAccumulator;
  readonly malformed: number;
  readonly outside: number;
  readonly untimestamped: number;
} {
  const acc: SessionMetaAccumulator = {
    sessionId: "",
    outputBytes: [],
    interruptCount: 0,
    ingestedRows: 0,
    pathEdits: new Map(),
  };
  let malformed = 0;
  let outside = 0;
  let untimestamped = 0;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim();
    if (!stripped) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(stripped);
    } catch {
      malformed += 1;
      continue;
    }
    if (!isRecord(payload)) {
      malformed += 1;
      continue;
    }
    captureSessionId(payload, acc);
    const placement = sessionRowWindow(payload, bounds);
    if (placement === "outside") outside += 1;
    else if (placement === "untimestamped") untimestamped += 1;
    else ingestSessionRow(payload, acc);
  }
  return { acc, malformed, outside, untimestamped };
}

/** Stream local CC/OMP session JSONLs for numeric/categorical metadata only (AE-01/03/10). */
export function readSessionJsonlMetadata(
  paths: readonly string[],
  options: ReadSessionJsonlOptions,
): SessionJsonlBridgeResult {
  const harnessKey = options.harness.trim().toLowerCase();
  const normalizedHarness = Object.hasOwn(HARNESS_ALIASES, harnessKey)
    ? HARNESS_ALIASES[harnessKey]!
    : sanitizeMetaStr(options.harness, {
        defaultValue: "unknown",
        lower: true,
      });
  const { found, missing } = expandSourcePaths(paths, SESSION_SUFFIXES);
  const bounds = parseEpochBounds(options.since, options.until);
  const bounded = bounds[0] !== null || bounds[1] !== null;

  const sessions: SessionMetadataEntry[] = [];
  const allBytes: number[] = [];
  let malformed = 0;
  let outside = 0;
  let untimestamped = 0;

  for (const filePath of found) {
    const fileRes = processSessionFile(filePath, bounds);
    malformed += fileRes.malformed;
    outside += fileRes.outside;
    untimestamped += fileRes.untimestamped;
    if (bounded && fileRes.acc.ingestedRows === 0) continue;
    allBytes.push(...fileRes.acc.outputBytes);
    sessions.push(finalizeSessionAcc(fileRes.acc, fileStem(filePath)));
  }

  const ordered = [...sessions].sort((a, b) =>
    compareCodePoints(a.session_id, b.session_id),
  );
  let totalInterrupts = 0;
  let totalEdits = 0;
  let repeatedEdits = 0;
  for (const sess of ordered) {
    totalInterrupts += sess.terminal_interrupt_count;
    totalEdits += sess.uncommitted_edit_churn.total_edits;
    repeatedEdits += sess.uncommitted_edit_churn.repeated_edit_count;
  }

  return {
    bridge: "session_jsonl",
    anchor: "AE-01/AE-03/AE-10",
    harness: normalizedHarness,
    status: sourceStatus(found.length, missing),
    sources_requested: paths.length,
    sources_found: found.length,
    sources_missing: missing,
    malformed_rows: malformed,
    rows_outside_window: outside,
    untimestamped_rows: untimestamped,
    session_count: ordered.length,
    sessions: ordered,
    aggregate: {
      tool_output_bytes: summarizeByteDist(allBytes),
      terminal_interrupt_count: totalInterrupts,
      total_edits: totalEdits,
      repeated_edit_count: repeatedEdits,
    },
  };
}
