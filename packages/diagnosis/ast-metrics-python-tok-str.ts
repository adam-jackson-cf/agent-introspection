/**
 * Python string and f-string literal scanner with PEP 701 expression extraction.
 *
 * Used by `ast-metrics-python-tok.ts`.
 */

import { PySyntaxError, type PyToken } from "./ast-metrics-python-ast";

export interface LexState {
  readonly src: string;
  pos: number;
  line: number;
  atLineStart: boolean;
  readonly indents: number[];
  readonly brackets: string[];
  readonly tokens: PyToken[];
}

export const STRING_PREFIXES = new Set([
  "r",
  "u",
  "b",
  "f",
  "rb",
  "br",
  "rf",
  "fr",
  "R",
  "U",
  "B",
  "F",
  "rB",
  "Rb",
  "RB",
  "bR",
  "Br",
  "BR",
  "rF",
  "Rf",
  "RF",
  "fR",
  "Fr",
  "FR",
]);

const FEXPR_OPEN = new Set(["(", "[", "{"]);
const FEXPR_CLOSE = new Set([")", "]", "}"]);
const CONV_CHARS = new Set(["r", "s", "a"]);

export function isNewlineChar(ch: string | undefined): boolean {
  return ch === "\n" || ch === "\r";
}

export function isQuoteChar(ch: string | undefined): boolean {
  return ch === "'" || ch === '"';
}

export function advanceNewline(st: LexState): void {
  if (st.src[st.pos] === "\r" && st.src[st.pos + 1] === "\n") st.pos += 2;
  else st.pos += 1;
  st.line += 1;
}

export function skipComment(st: LexState): void {
  while (st.pos < st.src.length && !isNewlineChar(st.src[st.pos])) {
    st.pos += 1;
  }
}

function stripFexprTrailer(raw: string): string {
  const trimmed = raw.trimEnd();
  if (!trimmed.endsWith("=")) return trimmed;
  const prev = trimmed[trimmed.length - 2] ?? "";
  if (
    prev === "=" ||
    prev === "!" ||
    prev === "<" ||
    prev === ">" ||
    prev === ":"
  ) {
    return trimmed;
  }
  return trimmed.slice(0, -1).trimEnd();
}

function isFexprSpecBreak(src: string, pos: number, depth: number): boolean {
  if (depth !== 0) return false;
  const ch = src[pos] ?? "";
  const nxt = src[pos + 1] ?? "";
  if (ch === ":" && nxt !== "=") return true;
  return ch === "!" && CONV_CHARS.has(nxt);
}

function stepFstringChar(st: LexState, depth: number): number {
  const ch = st.src[st.pos] ?? "";
  if (isNewlineChar(ch)) {
    advanceNewline(st);
    return depth;
  }
  if (isQuoteChar(ch)) {
    scanQuotedBody(st, ch, false, null);
    return depth;
  }
  if (ch === "#") {
    skipComment(st);
    return depth;
  }
  st.pos += 1;
  if (FEXPR_OPEN.has(ch)) return depth + 1;
  return FEXPR_CLOSE.has(ch) ? depth - 1 : depth;
}

function scanFstringBrace(st: LexState, fExprs: string[]): void {
  let depth = 1;
  st.pos += 1;
  const exprStart = st.pos;
  let exprEnd = -1;
  while (st.pos < st.src.length && depth > 0) {
    if (exprEnd < 0 && isFexprSpecBreak(st.src, st.pos, depth - 1)) {
      exprEnd = st.pos;
    }
    depth = stepFstringChar(st, depth);
  }
  if (depth !== 0) {
    throw new PySyntaxError(
      `Unterminated f-string expression at line ${st.line}`,
    );
  }
  const endPos = exprEnd >= 0 ? exprEnd : st.pos - 1;
  const cleaned = stripFexprTrailer(st.src.slice(exprStart, endPos));
  if (cleaned) fExprs.push(cleaned);
}

function consumeEscape(st: LexState, quote: string): void {
  st.pos += 1;
  if (st.pos >= st.src.length) return;
  const nxt = st.src[st.pos];
  if (isNewlineChar(nxt)) advanceNewline(st);
  else if (nxt === "\\" || nxt === quote) st.pos += 1;
}

function matchQuoteEnd(st: LexState, quote: string, triple: boolean): boolean {
  if (st.src[st.pos] !== quote) return false;
  if (!triple) {
    st.pos += 1;
    return true;
  }
  if (st.src[st.pos + 1] === quote && st.src[st.pos + 2] === quote) {
    st.pos += 3;
    return true;
  }
  return false;
}

function handleFstringOpen(st: LexState, fExprs: string[]): void {
  if (st.src[st.pos + 1] === "{") st.pos += 2;
  else scanFstringBrace(st, fExprs);
}

function stepQuotedNewline(st: LexState, triple: boolean): void {
  if (!triple)
    throw new PySyntaxError(`Unterminated string at line ${st.line}`);
  advanceNewline(st);
}

function stepQuotedBodyChar(
  st: LexState,
  quote: string,
  triple: boolean,
  fExprs: string[] | null,
): boolean {
  const ch = st.src[st.pos] ?? "";
  if (ch === "\\") consumeEscape(st, quote);
  else if (fExprs !== null && ch === "{") handleFstringOpen(st, fExprs);
  else if (matchQuoteEnd(st, quote, triple)) return true;
  else if (isNewlineChar(ch)) stepQuotedNewline(st, triple);
  else st.pos += 1;
  return false;
}

export function scanQuotedBody(
  st: LexState,
  quote: string,
  isFstring: boolean,
  fExprs: string[] | null,
): void {
  const triple = st.src[st.pos + 1] === quote && st.src[st.pos + 2] === quote;
  st.pos += triple ? 3 : 1;
  const activeFExprs = isFstring ? fExprs : null;
  while (st.pos < st.src.length) {
    if (stepQuotedBodyChar(st, quote, triple, activeFExprs)) return;
  }
  throw new PySyntaxError(`Unterminated string literal at line ${st.line}`);
}

export function scanString(st: LexState, prefix: string): void {
  const startLine = st.line;
  const quote = st.src[st.pos] ?? "";
  const isFstring = prefix.includes("f") || prefix.includes("F");
  const fExprs: string[] = [];
  scanQuotedBody(st, quote, isFstring, isFstring ? fExprs : null);
  const tok: PyToken =
    fExprs.length > 0
      ? {
          kind: "STRING",
          value: quote,
          line: startLine,
          endLine: st.line,
          fExprs,
        }
      : { kind: "STRING", value: quote, line: startLine, endLine: st.line };
  st.tokens.push(tok);
}
