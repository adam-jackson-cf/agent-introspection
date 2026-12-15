/**
 * Antigravity CLI (`agy`) local readers:
 * - Incremental `transcript.jsonl` `PLANNER_RESPONSE` + tool exit reader (never retains raw text/thinking/args/output)
 * - Re-exports step timing resolution and read-only `conversation_summaries.db` parent linker
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
export {
  lookupParentConversation,
  lookupParentConversationDetailed,
  type ParentLookupOptions,
  type ParentLookupResult,
  type SqliteBackend,
} from "./agy-parent-db";
export { resolvePlannerStepTimings } from "./agy-step-timing";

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

export interface AgyToolExit {
  stepIndex: number;
  exitCode: number;
  errorSummary: string;
}

const EXIT_SUMMARY_RAW_CHARS = 400;
const LOOKUP_TAIL_BYTES = 65_536;
const COMMAND_OUTPUT_MARKER = "Command output:";
const EXIT_HEADER_RE = /^Command exited with code\b/i;
const DIVIDER_LINE_RE = /^[-=_*#]{3,}$/;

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

export function extractExitErrorSummary(
  content: unknown,
  exitCode: number,
): string {
  if (exitCode === 0 || typeof content !== "string" || !content) return "";
  const markerIdx = content.indexOf(COMMAND_OUTPUT_MARKER);
  const tail =
    markerIdx >= 0
      ? content.slice(markerIdx + COMMAND_OUTPUT_MARKER.length)
      : content;
  for (const raw of tail.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || EXIT_HEADER_RE.test(line) || DIVIDER_LINE_RE.test(line)) {
      continue;
    }
    return line.slice(0, EXIT_SUMMARY_RAW_CHARS);
  }
  return "";
}

function parsePlannerStepObj(
  obj: Record<string, unknown>,
  seenStepIndices: Set<number>,
  fallbackNs: bigint,
): AgyPlannerStep | null {
  if (obj["type"] !== "PLANNER_RESPONSE") return null;
  const stepIndex = obj["step_index"];
  if (typeof stepIndex !== "number" || !Number.isInteger(stepIndex)) {
    return null;
  }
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

function parseToolExitObj(obj: Record<string, unknown>): AgyToolExit | null {
  const stepIndex = obj["step_index"];
  const exitCode = obj["exit_code"];
  if (
    typeof stepIndex !== "number" ||
    !Number.isInteger(stepIndex) ||
    typeof exitCode !== "number" ||
    !Number.isInteger(exitCode)
  ) {
    return null;
  }
  return {
    stepIndex,
    exitCode,
    errorSummary: extractExitErrorSummary(obj["content"], exitCode),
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

function collectTranscriptChunk(
  text: string,
  seenStepIndices: Set<number>,
  fallbackNs: bigint,
): { steps: AgyPlannerStep[]; toolExits: AgyToolExit[] } {
  const steps: AgyPlannerStep[] = [];
  const toolExits: AgyToolExit[] = [];
  for (const rawLine of text.split("\n")) {
    const obj = parsePlannerObj(rawLine);
    if (!obj) continue;
    const step = parsePlannerStepObj(obj, seenStepIndices, fallbackNs);
    if (step) steps.push(step);
    const exit = parseToolExitObj(obj);
    if (exit) toolExits.push(exit);
  }
  return { steps, toolExits };
}

export function readNewPlannerSteps(
  transcriptPath: string,
  offset: number,
  seenStepIndices: Set<number>,
  fallbackNs: bigint,
): { steps: AgyPlannerStep[]; toolExits: AgyToolExit[]; newOffset: number } {
  const size = safeFileSize(transcriptPath);
  if (size === null) return { steps: [], toolExits: [], newOffset: offset };
  const startOffset = offset < 0 || offset > size ? 0 : offset;
  if (startOffset === size) {
    return { steps: [], toolExits: [], newOffset: startOffset };
  }
  const buf = readSliceFromOffset(transcriptPath, startOffset, size);
  const lastNewline = buf ? buf.lastIndexOf(0x0a) : -1;
  if (!buf || lastNewline < 0) {
    return { steps: [], toolExits: [], newOffset: startOffset };
  }
  const { steps, toolExits } = collectTranscriptChunk(
    buf.subarray(0, lastNewline + 1).toString("utf8"),
    seenStepIndices,
    fallbackNs,
  );
  return { steps, toolExits, newOffset: startOffset + lastNewline + 1 };
}

function findMatchingStepExit(
  text: string,
  stepIdx: number,
): AgyToolExit | null {
  let match: AgyToolExit | null = null;
  for (const rawLine of text.split("\n")) {
    const obj = parsePlannerObj(rawLine);
    const exit = obj ? parseToolExitObj(obj) : null;
    if (exit?.stepIndex === stepIdx) match = exit;
  }
  return match;
}

export function lookupStepExitInTranscript(
  transcriptPath: string,
  stepIdx: number,
): AgyToolExit | null {
  if (!transcriptPath || !Number.isInteger(stepIdx) || stepIdx < 0) {
    return null;
  }
  const size = safeFileSize(transcriptPath);
  if (!size) return null;
  const startOffset = Math.max(0, size - LOOKUP_TAIL_BYTES);
  const buf = readSliceFromOffset(transcriptPath, startOffset, size);
  if (!buf?.length) return null;
  return findMatchingStepExit(buf.toString("utf8"), stepIdx);
}
