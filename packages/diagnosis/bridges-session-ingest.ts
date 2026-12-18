/**
 * Row/message/block ingestion helpers for CC/OMP session JSONL metadata extraction.
 */

import { createHash } from "node:crypto";
import {
  MAX_META_LEN,
  SECRET_TOKEN_RE,
  coerceBridgeBool,
  extractTsEpoch,
  firstPresent,
  isRecord,
  sanitizeMetaStr,
  withinBounds,
  type EpochBounds,
} from "./bridges-shared";
import { tupleKey } from "./fault-linkage-time";

export interface PathEditEntry {
  readonly basename: string;
  readonly digest: string;
  count: number;
}

export interface SessionMetaAccumulator {
  sessionId: string;
  readonly outputBytes: number[];
  interruptCount: number;
  ingestedRows: number;
  readonly pathEdits: Map<string, PathEditEntry>;
}

const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "edit",
  "multiedit",
  "write",
  "notebookedit",
  "apply_patch",
  "patch",
]);
const INTERRUPT_TYPES: ReadonlySet<string> = new Set([
  "interrupt",
  "user_interrupt",
  "turn_aborted",
  "abort",
  "terminal_interrupt",
]);
const INTERRUPT_STOP_REASONS: ReadonlySet<string> = new Set([
  "interrupted",
  "aborted",
  "user_abort",
  "user_interrupt",
]);
const TOOL_USE_ROW_TYPES: ReadonlySet<string> = new Set([
  "tool_use",
  "toolcall",
  "tool_call",
  "tool_execution_start",
]);
const TOOL_RESULT_ROW_TYPES: ReadonlySet<string> = new Set([
  "tool_result",
  "toolresult",
  "tool_execution_end",
]);
const CC_INTERRUPT_PREFIX = "[Request interrupted by user";
const SESSION_TS_KEYS: readonly string[] = ["timestamp", "ts", "time"];

function byteLengthOfArray(items: readonly unknown[]): number | null {
  let total = 0;
  let counted = false;
  for (const item of items) {
    if (typeof item === "string") {
      total += Buffer.byteLength(item, "utf8");
      counted = true;
    } else if (isRecord(item) && typeof item["text"] === "string") {
      total += Buffer.byteLength(item["text"], "utf8");
      counted = true;
    }
  }
  return counted ? total : null;
}

function byteLengthOfContent(value: unknown): number | null {
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (Array.isArray(value)) return byteLengthOfArray(value);
  if (isRecord(value) && typeof value["text"] === "string") {
    return Buffer.byteLength(value["text"], "utf8");
  }
  return null;
}

function hashAndBasename(rawPath: string): readonly [string, string] | null {
  const cleaned = rawPath.trim().replaceAll("\\", "/");
  if (!cleaned) return null;
  const segments = cleaned
    .split("/")
    .filter((seg) => seg !== "" && seg !== ".");
  const base = segments[segments.length - 1] ?? "";
  if (!base || SECRET_TOKEN_RE.test(base)) return null;
  const digest = createHash("sha256")
    .update(cleaned, "utf8")
    .digest("hex")
    .slice(0, 16);
  return [base.slice(0, MAX_META_LEN), digest];
}

function isInterruptBlock(block: unknown): boolean {
  if (typeof block === "string") {
    return block.trimStart().startsWith(CC_INTERRUPT_PREFIX);
  }
  return (
    isRecord(block) &&
    typeof block["text"] === "string" &&
    block["text"].trimStart().startsWith(CC_INTERRUPT_PREFIX)
  );
}

function isCcInterruptText(content: unknown): boolean {
  if (typeof content === "string") {
    return content.trimStart().startsWith(CC_INTERRUPT_PREFIX);
  }
  return Array.isArray(content) && content.some(isInterruptBlock);
}

export function sessionRowWindow(
  row: Readonly<Record<string, unknown>>,
  bounds: EpochBounds,
): "in" | "outside" | "untimestamped" {
  if (bounds[0] === null && bounds[1] === null) return "in";
  const ts = extractTsEpoch(row, SESSION_TS_KEYS);
  if (ts === null) return "untimestamped";
  return withinBounds(ts[0], bounds) ? "in" : "outside";
}

function recordToolCallEdit(
  toolName: unknown,
  args: unknown,
  acc: SessionMetaAccumulator,
): void {
  if (
    typeof toolName !== "string" ||
    !EDIT_TOOL_NAMES.has(toolName.trim().toLowerCase()) ||
    !isRecord(args)
  ) {
    return;
  }
  const rawPath = firstPresent(args, [
    "file_path",
    "path",
    "notebook_path",
    "target_file",
  ]);
  if (typeof rawPath !== "string") return;
  const pair = hashAndBasename(rawPath);
  if (pair === null) return;
  const [base, digest] = pair;
  const key = tupleKey(base, digest);
  const existing = acc.pathEdits.get(key);
  if (existing !== undefined) existing.count += 1;
  else acc.pathEdits.set(key, { basename: base, digest, count: 1 });
}

function extractExplicitOutputBytes(
  record: Readonly<Record<string, unknown>>,
): number | null {
  for (const key of [
    "output_length",
    "outputLength",
    "output_bytes",
    "outputBytes",
  ]) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      return Math.trunc(val);
    }
  }
  return null;
}

const TOOL_USE_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "tool_use",
  "toolCall",
  "tool_call",
]);
const TOOL_RESULT_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "tool_result",
  "toolResult",
]);

function recordMeasuredBytes(
  record: Readonly<Record<string, unknown>>,
  fallbackContent: unknown,
  acc: SessionMetaAccumulator,
): void {
  const explicit = extractExplicitOutputBytes(record);
  const measured =
    explicit !== null ? explicit : byteLengthOfContent(fallbackContent);
  if (measured !== null) acc.outputBytes.push(measured);
}

function inspectContentBlocks(
  blocks: readonly unknown[],
  acc: SessionMetaAccumulator,
): void {
  for (const block of blocks) {
    if (!isRecord(block)) continue;
    const btype = String(block["type"] ?? "").trim();
    if (TOOL_USE_BLOCK_TYPES.has(btype)) {
      const args = Object.hasOwn(block, "input")
        ? block["input"]
        : block["arguments"];
      recordToolCallEdit(block["name"], args, acc);
    } else if (TOOL_RESULT_BLOCK_TYPES.has(btype)) {
      recordMeasuredBytes(block, block["content"], acc);
    }
  }
}

function getStopReason(record: Readonly<Record<string, unknown>>): string {
  const raw = Object.hasOwn(record, "stop_reason")
    ? record["stop_reason"]
    : record["stopReason"];
  return String(raw ?? "")
    .trim()
    .toLowerCase();
}

function rowHasInterruptSignal(
  row: Readonly<Record<string, unknown>>,
  rowType: string,
): boolean {
  const subtype = String(row["subtype"] ?? "")
    .trim()
    .toLowerCase();
  return (
    coerceBridgeBool(row["interrupted"]) ||
    coerceBridgeBool(row["is_interrupt"]) ||
    INTERRUPT_TYPES.has(rowType) ||
    subtype === "interrupted" ||
    INTERRUPT_STOP_REASONS.has(getStopReason(row))
  );
}

function ingestSessionMessage(
  rowType: string,
  message: Readonly<Record<string, unknown>>,
  acc: SessionMetaAccumulator,
): void {
  if (INTERRUPT_STOP_REASONS.has(getStopReason(message))) {
    acc.interruptCount += 1;
  }
  const content = message["content"];
  if (
    (rowType === "user" || message["role"] === "user") &&
    isCcInterruptText(content)
  ) {
    acc.interruptCount += 1;
  }
  if (message["role"] === "toolResult") {
    recordMeasuredBytes(message, content, acc);
  } else if (Array.isArray(content)) {
    inspectContentBlocks(content, acc);
  }
}

export function captureSessionId(
  row: Readonly<Record<string, unknown>>,
  acc: SessionMetaAccumulator,
): void {
  if (acc.sessionId) return;
  let sid = firstPresent(row, ["sessionId", "session_id"]);
  if (
    sid === null &&
    String(row["type"] ?? "")
      .trim()
      .toLowerCase() === "session"
  ) {
    sid = row["id"] ?? null;
  }
  if (sid !== null) acc.sessionId = sanitizeMetaStr(sid);
}

function ingestRowToolSignals(
  row: Readonly<Record<string, unknown>>,
  rowType: string,
  acc: SessionMetaAccumulator,
): void {
  const explicitBytes = extractExplicitOutputBytes(row);
  if (explicitBytes !== null) {
    acc.outputBytes.push(explicitBytes);
  } else if (TOOL_RESULT_ROW_TYPES.has(rowType)) {
    const measured = byteLengthOfContent(
      firstPresent(row, ["content", "result", "output"]),
    );
    if (measured !== null) acc.outputBytes.push(measured);
  }
  if (TOOL_USE_ROW_TYPES.has(rowType)) {
    const args = Object.hasOwn(row, "input") ? row["input"] : row["arguments"];
    const name = Object.hasOwn(row, "name") ? row["name"] : row["tool"];
    recordToolCallEdit(name, args, acc);
  }
}

export function ingestSessionRow(
  row: Readonly<Record<string, unknown>>,
  acc: SessionMetaAccumulator,
): void {
  acc.ingestedRows += 1;
  const rowType = String(row["type"] ?? "")
    .trim()
    .toLowerCase();
  if (rowHasInterruptSignal(row, rowType)) acc.interruptCount += 1;
  ingestRowToolSignals(row, rowType, acc);
  const message = row["message"];
  if (isRecord(message)) {
    ingestSessionMessage(rowType, message, acc);
  } else if (rowType === "user" && isCcInterruptText(row["content"])) {
    acc.interruptCount += 1;
  }
}
