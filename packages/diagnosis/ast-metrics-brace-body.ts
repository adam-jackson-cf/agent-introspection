/**
 * Brace-language signature joining and complexity body scorer.
 *
 * Exact TypeScript port of lines 1190-1380 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import { findBlockEnd } from "./ast-metrics-brace-strip";

export interface BraceMetrics {
  cyclomatic: number;
  cognitive: number;
  maxNesting: number;
  branches: number;
  returns: number;
}

const TYPE_BRACE_PREV = new Set(":|&,");
const TYPE_BRACE_KEYWORDS = ["interface", "struct"] as const;

const MAX_SIGNATURE_LINES = 32;
const SIGNATURE_TERMINATORS = ["{", ";", "=>"] as const;
const SIGNATURE_CONTINUE_START = [
  "{",
  ":",
  "=>",
  "|",
  "&",
  "extends ",
  "implements ",
] as const;
const SIGNATURE_CONTINUE_END = [":", "|", "&"] as const;

const BRACE_BOOL_OP = /&&|\|\|/g;
const BRACE_ELSE_IF = /\belse\s+if\b/;
const BRACE_ELSE_IF_G = /\belse\s+if\b/g;
const BRACE_CONTROL_G = /\b(?:if|for|while|switch|select|catch)\b/g;
const BRACE_ELSE = /\belse\b/;
const BRACE_CASE = /^\s*case\b/;
const BRACE_RETURN_G = /\breturn\b/g;
const BRACE_TERNARY_G = /\?[^?:.\n]+:/g;

function countMatches(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

const OPEN_SIG_CHARS = new Set(["(", "[", "{"]);
const CLOSE_SIG_CHARS = new Set([")", "]", "}"]);
const NON_GENERIC_AFTER_LT = new Set([" ", "\t", "=", "<"]);

function signatureDepth(
  line: string,
  col: number,
  depth: number,
  angleGenerics: boolean,
): number {
  const ch = line[col] ?? "";
  if (OPEN_SIG_CHARS.has(ch) || (angleGenerics && ch === "<")) {
    return depth + 1;
  }
  const prevChar = col > 0 ? line[col - 1] : "";
  const closesAngle = angleGenerics && ch === ">" && prevChar !== "=";
  if (CLOSE_SIG_CHARS.has(ch) || closesAngle) {
    return Math.max(0, depth - 1);
  }
  return depth;
}

function isTypeBrace(line: string, col: number, prev: string): boolean {
  if (TYPE_BRACE_PREV.has(prev)) return true;
  const before = line.slice(0, col).trimEnd();
  return TYPE_BRACE_KEYWORDS.some((kw) => before.endsWith(kw));
}

export function findBodyOpen(
  codeLines: readonly string[],
  startIdx: number,
  angleGenerics: boolean,
): readonly [number, number] | null {
  let depth = 0;
  let prev = "";
  for (let idx = startIdx; idx < codeLines.length; idx += 1) {
    const line = codeLines[idx] ?? "";
    for (let col = 0; col < line.length; col += 1) {
      const ch = line[col] ?? "";
      if (/\s/.test(ch)) continue;
      if (depth === 0 && ch === "{" && !isTypeBrace(line, col, prev)) {
        return [idx, col];
      }
      depth = signatureDepth(line, col, depth, angleGenerics);
      prev = ch;
    }
  }
  return null;
}

export function findSignatureBlockEnd(
  codeLines: readonly string[],
  startIdx: number,
  angleGenerics: boolean,
): number {
  const opener = findBodyOpen(codeLines, startIdx, angleGenerics);
  if (opener === null) return findBlockEnd(codeLines, startIdx);
  return findBlockEnd(codeLines, opener[0], opener[1]);
}

function signatureContinues(line: string, nextLine: string): boolean {
  const tail = line.slice(line.lastIndexOf(")") + 1);
  if (SIGNATURE_TERMINATORS.some((tok) => tail.includes(tok))) return false;
  const nextTrimmed = nextLine.trimStart();
  const tailTrimmed = tail.trimEnd();
  return (
    SIGNATURE_CONTINUE_START.some((tok) => nextTrimmed.startsWith(tok)) ||
    SIGNATURE_CONTINUE_END.some((tok) => tailTrimmed.endsWith(tok))
  );
}

function updateAngleCount(line: string, col: number, angles: number): number {
  const ch = line[col] ?? "";
  if (ch === "<" && !NON_GENERIC_AFTER_LT.has(line[col + 1] ?? "")) {
    return angles + 1;
  }
  if (ch === ">" && angles > 0 && (col === 0 || line[col - 1] !== "=")) {
    return angles - 1;
  }
  return angles;
}

function signatureOpenDelims(
  line: string,
  startParens: number,
  startAngles: number,
  angleGenerics: boolean,
): readonly [number, number] {
  let parens = startParens;
  let angles = startAngles;
  for (let col = 0; col < line.length; col += 1) {
    const ch = line[col] ?? "";
    if (ch === "(") parens += 1;
    else if (ch === ")") parens -= 1;
    else if (angleGenerics) angles = updateAngleCount(line, col, angles);
  }
  return [parens, angles];
}

export function joinedSignature(
  codeLines: readonly string[],
  startIdx: number,
  angleGenerics: boolean,
): readonly [string, number] {
  let parens = 0;
  let angles = 0;
  const parts: string[] = [];
  const last = Math.min(codeLines.length, startIdx + MAX_SIGNATURE_LINES) - 1;
  for (let idx = startIdx; idx <= last; idx += 1) {
    const line = codeLines[idx] ?? "";
    parts.push(line);
    [parens, angles] = signatureOpenDelims(line, parens, angles, angleGenerics);
    const nextLine = codeLines[idx + 1] ?? "";
    if (
      parens <= 0 &&
      angles <= 0 &&
      (idx === last || !signatureContinues(line, nextLine))
    ) {
      return [parts.join(" "), idx];
    }
  }
  return [codeLines[startIdx] ?? "", startIdx];
}

function scoreBraceLine(
  line: string,
  controlDepth: number,
  metrics: BraceMetrics,
  countTernary: boolean,
): boolean {
  const stripped = line.trim();
  if (!stripped) return false;
  metrics.returns += countMatches(stripped, BRACE_RETURN_G);
  const boolOps = countMatches(stripped, BRACE_BOOL_OP);
  if (boolOps > 0) {
    metrics.cyclomatic += boolOps;
    metrics.cognitive += 1;
  }
  if (countTernary) {
    const ternaries = countMatches(stripped, BRACE_TERNARY_G);
    if (ternaries > 0) {
      metrics.cyclomatic += ternaries;
      metrics.branches += ternaries;
      metrics.cognitive += ternaries * (1 + controlDepth);
    }
  }
  if (BRACE_CASE.test(stripped)) {
    metrics.cyclomatic += 1;
    metrics.branches += 1;
  }
  if (BRACE_ELSE_IF.test(stripped)) {
    metrics.cyclomatic += 1;
    metrics.branches += 1;
    metrics.cognitive += 1;
    return true;
  }
  const cleanedLine = stripped.replace(BRACE_ELSE_IF_G, "");
  const ctrlCount = countMatches(cleanedLine, BRACE_CONTROL_G);
  if (ctrlCount > 0) {
    metrics.cyclomatic += ctrlCount;
    metrics.branches += ctrlCount;
    metrics.cognitive += ctrlCount * (1 + controlDepth);
    return true;
  }
  if (BRACE_ELSE.test(cleanedLine)) {
    metrics.cognitive += 1;
    return true;
  }
  return false;
}

export function braceBodyStart(
  codeLines: readonly string[],
  startIdx: number,
  angleGenerics: boolean,
): readonly [number, number] | null {
  const opener = findBodyOpen(codeLines, startIdx, angleGenerics);
  return opener === null ? null : [opener[0], opener[1] + 1];
}

function applyLineBraces(
  line: string,
  initialPending: boolean,
  stack: boolean[],
  state: { controlDepth: number; metrics: BraceMetrics },
): void {
  let pendingControl = initialPending;
  for (const ch of line) {
    if (ch === "{") {
      stack.push(pendingControl);
      if (pendingControl) {
        state.controlDepth += 1;
        state.metrics.maxNesting = Math.max(
          state.metrics.maxNesting,
          state.controlDepth,
        );
        pendingControl = false;
      }
    } else if (ch === "}" && stack.length > 0 && stack.pop()) {
      state.controlDepth = Math.max(0, state.controlDepth - 1);
    }
  }
}

export function analyzeBraceBody(
  codeLines: readonly string[],
  bodyStart: readonly [number, number] | null,
  endIdx: number,
  countTernary: boolean,
): BraceMetrics {
  const metrics: BraceMetrics = {
    cyclomatic: 1,
    cognitive: 0,
    maxNesting: 0,
    branches: 0,
    returns: 0,
  };
  if (bodyStart === null || bodyStart[0] > endIdx) return metrics;
  const [startIdx, bodyCol] = bodyStart;
  const stack: boolean[] = [];
  const state = { controlDepth: 0, metrics };
  for (let idx = startIdx; idx <= endIdx; idx += 1) {
    const rawLine = codeLines[idx] ?? "";
    const line = idx === startIdx ? rawLine.slice(bodyCol) : rawLine;
    const isControl = scoreBraceLine(
      line,
      state.controlDepth,
      metrics,
      countTernary,
    );
    applyLineBraces(line, isControl, stack, state);
  }
  return metrics;
}
