/**
 * Zero-dependency Python 3.12 indentation-aware tokenizer.
 *
 * Produces NAME, NUMBER, STRING, OP, NEWLINE, INDENT, DEDENT, and EOF tokens
 * with 1-based line and endLine coordinates matching CPython `ast`.
 */

import { PySyntaxError, type PyToken } from "./ast-metrics-python-ast";
import {
  STRING_PREFIXES,
  advanceNewline,
  isNewlineChar,
  isQuoteChar,
  scanString,
  skipComment,
  type LexState,
} from "./ast-metrics-python-tok-str";

const THREE_CHAR_OPS = new Set(["...", "**=", "//=", "<<=", ">>="]);
const TWO_CHAR_OPS = new Set([
  "->",
  ":=",
  "==",
  "!=",
  "<=",
  ">=",
  "**",
  "//",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "@=",
  "&=",
  "|=",
  "^=",
]);
const ONE_CHAR_OPS = new Set("()[]{}.,:;@=+-*/%&|^~<>!");
const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_CONT = /[A-Za-z0-9_\u0080-\uffff]/;
const DIGIT_RE = /[0-9]/;
const WS_CHARS = new Set([" ", "\t", "\f"]);
const OPEN_TO_CLOSE: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
};
const CLOSE_BRACKETS = new Set([")", "]", "}"]);
const NUMBER_TOKEN_RE =
  /^(?:0[xX][0-9A-Fa-f_]+|0[oO][0-7_]+|0[bB][01_]+|(?:[0-9][0-9_]*(?:\.(?!\.)[0-9_]*)?|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9_]+)?[jJ]?)/;

function isLineEndChar(ch: string | undefined): boolean {
  return ch === undefined || isNewlineChar(ch);
}

function measureIndent(st: LexState): number | null {
  let cols = 0;
  while (st.pos < st.src.length) {
    const ch = st.src[st.pos];
    if (ch === " ") cols += 1;
    else if (ch === "\t") cols = Math.floor(cols / 8 + 1) * 8;
    else if (ch === "\f") cols = 0;
    else break;
    st.pos += 1;
  }
  const ch = st.src[st.pos];
  if (isLineEndChar(ch) || ch === "#") {
    if (ch === "#") skipComment(st);
    if (st.pos < st.src.length) advanceNewline(st);
    return null;
  }
  return cols;
}

function applyIndent(st: LexState, cols: number): void {
  const top = st.indents[st.indents.length - 1] ?? 0;
  if (cols > top) {
    st.indents.push(cols);
    st.tokens.push({
      kind: "INDENT",
      value: "",
      line: st.line,
      endLine: st.line,
    });
    return;
  }
  while (cols < (st.indents[st.indents.length - 1] ?? 0)) {
    st.indents.pop();
    st.tokens.push({
      kind: "DEDENT",
      value: "",
      line: st.line,
      endLine: st.line,
    });
  }
  if (cols !== (st.indents[st.indents.length - 1] ?? 0)) {
    throw new PySyntaxError(
      `Unindent does not match outer level at line ${st.line}`,
    );
  }
}

function scanNumber(st: LexState): void {
  const line = st.line;
  const match = NUMBER_TOKEN_RE.exec(st.src.slice(st.pos));
  const value = match?.[0] ?? st.src.slice(st.pos, st.pos + 1);
  st.pos += value.length;
  st.tokens.push({ kind: "NUMBER", value, line, endLine: line });
}

function scanIdentOrString(st: LexState): void {
  const start = st.pos;
  const line = st.line;
  while (st.pos < st.src.length && IDENT_CONT.test(st.src[st.pos] ?? "")) {
    st.pos += 1;
  }
  const word = st.src.slice(start, st.pos);
  if (isQuoteChar(st.src[st.pos]) && STRING_PREFIXES.has(word)) {
    scanString(st, word);
    return;
  }
  st.tokens.push({ kind: "NAME", value: word, line, endLine: line });
}

function scanOperator(st: LexState): void {
  const line = st.line;
  const three = st.src.slice(st.pos, st.pos + 3);
  if (THREE_CHAR_OPS.has(three)) {
    st.pos += 3;
    st.tokens.push({ kind: "OP", value: three, line, endLine: line });
    return;
  }
  const two = st.src.slice(st.pos, st.pos + 2);
  if (TWO_CHAR_OPS.has(two)) {
    st.pos += 2;
    st.tokens.push({ kind: "OP", value: two, line, endLine: line });
    return;
  }
  const ch = st.src[st.pos] ?? "";
  if (!ONE_CHAR_OPS.has(ch)) {
    throw new PySyntaxError(
      `Unexpected character ${JSON.stringify(ch)} at line ${line}`,
    );
  }
  st.pos += 1;
  if (ch in OPEN_TO_CLOSE) {
    st.brackets.push(OPEN_TO_CLOSE[ch] ?? "");
  } else if (CLOSE_BRACKETS.has(ch) && st.brackets.pop() !== ch) {
    throw new PySyntaxError(`Unmatched '${ch}' at line ${line}`);
  }
  st.tokens.push({ kind: "OP", value: ch, line, endLine: line });
}

function handleLineContinuation(st: LexState): void {
  st.pos += 1;
  if (isNewlineChar(st.src[st.pos])) {
    advanceNewline(st);
    return;
  }
  throw new PySyntaxError(
    `Unexpected character after line continuation at line ${st.line}`,
  );
}

function handleNewline(st: LexState): void {
  const line = st.line;
  advanceNewline(st);
  if (st.brackets.length > 0) return;
  const last = st.tokens[st.tokens.length - 1];
  if (
    last &&
    last.kind !== "NEWLINE" &&
    last.kind !== "INDENT" &&
    last.kind !== "DEDENT"
  ) {
    st.tokens.push({ kind: "NEWLINE", value: "\n", line, endLine: line });
  }
  st.atLineStart = true;
}

function isNumberStart(st: LexState, ch: string): boolean {
  return (
    DIGIT_RE.test(ch) || (ch === "." && DIGIT_RE.test(st.src[st.pos + 1] ?? ""))
  );
}

function scanNextToken(st: LexState): void {
  const ch = st.src[st.pos] ?? "";
  if (WS_CHARS.has(ch)) st.pos += 1;
  else if (ch === "#") skipComment(st);
  else if (isNewlineChar(ch)) handleNewline(st);
  else if (ch === "\\") handleLineContinuation(st);
  else if (isQuoteChar(ch)) scanString(st, "");
  else if (isNumberStart(st, ch)) scanNumber(st);
  else if (IDENT_START.test(ch)) scanIdentOrString(st);
  else scanOperator(st);
}

function finishTokens(st: LexState): PyToken[] {
  if (st.brackets.length > 0) {
    throw new PySyntaxError(
      `Unclosed bracket '${st.brackets[st.brackets.length - 1]}'`,
    );
  }
  const last = st.tokens[st.tokens.length - 1];
  if (last && last.kind !== "NEWLINE" && last.kind !== "DEDENT") {
    st.tokens.push({
      kind: "NEWLINE",
      value: "\n",
      line: st.line,
      endLine: st.line,
    });
  }
  while (st.indents.length > 1) {
    st.indents.pop();
    st.tokens.push({
      kind: "DEDENT",
      value: "",
      line: st.line,
      endLine: st.line,
    });
  }
  st.tokens.push({ kind: "EOF", value: "", line: st.line, endLine: st.line });
  return st.tokens;
}

export function tokenizePython(source: string): PyToken[] {
  const st: LexState = {
    src: source.startsWith("\ufeff") ? source.slice(1) : source,
    pos: 0,
    line: 1,
    atLineStart: true,
    indents: [0],
    brackets: [],
    tokens: [],
  };
  while (st.pos < st.src.length) {
    if (st.atLineStart && st.brackets.length === 0) {
      const cols = measureIndent(st);
      if (cols === null) continue;
      applyIndent(st, cols);
      st.atLineStart = false;
      continue;
    }
    scanNextToken(st);
  }
  return finishTokens(st);
}
