/**
 * Antigravity CLI (`agy`) local readers:
 * - Incremental `transcript.jsonl` `PLANNER_RESPONSE` reader (never retains raw text/thinking/args)
 * - Read-only `conversation_summaries.db` parent-conversation linker (zero third-party deps)
 */

import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface AgyPlannerStep {
  stepIndex: number;
  model: string;
  status: string;
  createdAtNs: bigint;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  hasThinking: boolean;
  toolCallCount: number;
}

function nonNegInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

export function parseTimestampNs(value: unknown, fallbackNs: bigint): bigint {
  if (typeof value !== "string" || !value.trim()) return fallbackNs;
  const ms = Date.parse(value.trim());
  if (!Number.isFinite(ms)) return fallbackNs;
  return BigInt(Math.trunc(ms)) * 1_000_000n;
}

function readSliceFromOffset(
  transcriptPath: string,
  startOffset: number,
  size: number,
): Buffer | null {
  let fd = -1;
  try {
    fd = openSync(transcriptPath, "r");
    const len = size - startOffset;
    const buf = Buffer.alloc(len);
    const bytesRead = readSync(fd, buf, 0, len, startOffset);
    return buf.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function parsePlannerObj(rawLine: string): Record<string, unknown> | null {
  if (!rawLine.trim()) return null;
  try {
    const parsed = JSON.parse(rawLine) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parsePlannerStepLine(
  rawLine: string,
  seenStepIndices: Set<number>,
  fallbackNs: bigint,
): AgyPlannerStep | null {
  const obj = parsePlannerObj(rawLine);
  if (!obj || obj["type"] !== "PLANNER_RESPONSE") return null;
  const stepIndex = obj["step_index"];
  if (typeof stepIndex !== "number" || !Number.isInteger(stepIndex))
    return null;
  if (seenStepIndices.has(stepIndex)) return null;
  seenStepIndices.add(stepIndex);
  const thinking = obj["thinking"];
  const toolCalls = obj["tool_calls"];
  return {
    stepIndex,
    model: typeof obj["model"] === "string" ? obj["model"] : "",
    status: typeof obj["status"] === "string" ? obj["status"] : "",
    createdAtNs: parseTimestampNs(obj["created_at"], fallbackNs),
    inputTokens: nonNegInt(obj["input_tokens"]),
    outputTokens: nonNegInt(obj["output_tokens"]),
    cacheReadTokens: nonNegInt(obj["cache_read_tokens"]),
    hasThinking: typeof thinking === "string" && thinking.trim().length > 0,
    toolCallCount: Array.isArray(toolCalls) ? toolCalls.length : 0,
  };
}

function safeFileSize(path: string): number | null {
  if (!path || !existsSync(path)) return null;
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

export function readNewPlannerSteps(
  transcriptPath: string,
  offset: number,
  seenStepIndices: Set<number>,
  fallbackNs: bigint,
): { steps: AgyPlannerStep[]; newOffset: number } {
  const size = safeFileSize(transcriptPath);
  if (size === null) return { steps: [], newOffset: offset };
  const startOffset = offset < 0 || offset > size ? 0 : offset;
  if (startOffset === size) return { steps: [], newOffset: startOffset };
  const buf = readSliceFromOffset(transcriptPath, startOffset, size);
  const lastNewline = buf ? buf.lastIndexOf(0x0a) : -1;
  if (!buf || lastNewline < 0) return { steps: [], newOffset: startOffset };
  const steps: AgyPlannerStep[] = [];
  for (const rawLine of buf
    .subarray(0, lastNewline + 1)
    .toString("utf8")
    .split("\n")) {
    const step = parsePlannerStepLine(rawLine, seenStepIndices, fallbackNs);
    if (step) steps.push(step);
  }
  return { steps, newOffset: startOffset + lastNewline + 1 };
}

function candidateSummaryDbs(transcriptPath: string): string[] {
  const candidates: string[] = [];
  if (transcriptPath) {
    let cur = dirname(transcriptPath);
    for (let depth = 0; depth < 8; depth += 1) {
      const db = join(cur, "conversation_summaries.db");
      if (existsSync(db)) {
        candidates.push(db);
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  const fallback = join(
    homedir(),
    ".gemini",
    "antigravity-cli",
    "conversation_summaries.db",
  );
  if (existsSync(fallback) && !candidates.includes(fallback)) {
    candidates.push(fallback);
  }
  return candidates;
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function querySqliteCli(dbPath: string, conversationId: string): string {
  const safeId = sqlQuote(conversationId);
  const queries = [
    `SELECT parent_id FROM conversation_parents WHERE conversation_id = ${safeId} LIMIT 1;`,
    `SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ${safeId} LIMIT 1;`,
  ];
  for (const sql of queries) {
    try {
      const out = execFileSync("sqlite3", ["-readonly", dbPath, sql], {
        encoding: "utf8",
        timeout: 400,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const first = out.split(/\r?\n/)[0]?.trim() ?? "";
      if (first) return first;
    } catch {
      // try next table / fail open
    }
  }
  return "";
}

export function lookupParentConversation(
  conversationId: string,
  transcriptPath: string,
): string {
  if (!conversationId) return "";
  for (const dbPath of candidateSummaryDbs(transcriptPath)) {
    const found = querySqliteCli(dbPath, conversationId);
    if (found) return found;
  }
  return "";
}
