/**
 * Brace-language comment/string/regex stripper and block/call delimiter scanners.
 *
 * Exact TypeScript port of lines 978-1188 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import { splitLines } from "./ast-metrics-types";

interface StripState {
  inBlockComment: boolean;
  quote: string | null;
  escape: boolean;
  lastCode: string;
}

const REGEX_PREV_CHARS = new Set("(,=:[!&|?{};+-*%~^");
const REGEX_PREV_KEYWORD =
  /(?:^|[^\w$])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
const REGEX_FLAG_CHAR = /[A-Za-z0-9_]/;

function regexAllowed(codeBuf: readonly string[], lastCode: string): boolean {
  const prefix = codeBuf.join("").trimEnd();
  if (!prefix) {
    return !lastCode || REGEX_PREV_CHARS.has(lastCode);
  }
  const lastChar = prefix[prefix.length - 1] ?? "";
  return REGEX_PREV_CHARS.has(lastChar) || REGEX_PREV_KEYWORD.test(prefix);
}

function regexLiteralEnd(line: string, start: number): number | null {
  let inClass = false;
  let idx = start + 1;
  while (idx < line.length) {
    const ch = line[idx] ?? "";
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (inClass) {
      inClass = ch !== "]";
    } else if (ch === "[") {
      inClass = true;
    } else if (ch === "/") {
      idx += 1;
      while (idx < line.length && REGEX_FLAG_CHAR.test(line[idx] ?? "")) {
        idx += 1;
      }
      return idx;
    }
    idx += 1;
  }
  return null;
}

function stripQuotedChar(
  ch: string,
  state: StripState,
  backtickEscapes: boolean,
): readonly [string, string, number] {
  if (state.escape) {
    state.escape = false;
    return [" ", "", 1];
  }
  if (ch === "\\" && (state.quote !== "`" || backtickEscapes)) {
    state.escape = true;
    return [" ", "", 1];
  }
  if (ch === state.quote) {
    state.quote = null;
    return [ch, "", 1];
  }
  return [" ", "", 1];
}

function stripLineChar(
  ch: string,
  nxt: string,
  state: StripState,
  backtickEscapes: boolean,
): readonly [string, string, number] {
  if (state.inBlockComment) {
    if (ch === "*" && nxt === "/") {
      state.inBlockComment = false;
      return ["  ", "*/", 2];
    }
    return [" ", ch, 1];
  }
  if (state.quote !== null) {
    return stripQuotedChar(ch, state, backtickEscapes);
  }
  if (ch === "/" && nxt === "*") {
    state.inBlockComment = true;
    return ["  ", "/*", 2];
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    state.quote = ch;
    return [ch, "", 1];
  }
  return [ch, "", 1];
}

function regexLiteralAt(
  rawLine: string,
  idx: number,
  codeBuf: readonly string[],
  state: StripState,
): number | null {
  const nxt = rawLine[idx + 1] ?? "";
  if (
    rawLine[idx] !== "/" ||
    nxt === "/" ||
    nxt === "*" ||
    !regexAllowed(codeBuf, state.lastCode)
  ) {
    return null;
  }
  return regexLiteralEnd(rawLine, idx);
}

function finalizeStripLine(
  codeBuf: readonly string[],
  commentBuf: readonly string[],
  state: StripState,
): readonly [string, string] {
  if (state.quote === "'" || state.quote === '"') {
    state.quote = null;
    state.escape = false;
  }
  const codeLine = codeBuf.join("");
  const stripped = codeLine.trimEnd();
  if (stripped) {
    state.lastCode = stripped[stripped.length - 1] ?? "";
  }
  return [codeLine, commentBuf.join("")];
}

function tryRegexStep(
  rawLine: string,
  idx: number,
  codeBuf: string[],
  state: StripState,
  regexLiterals: boolean,
): number | null {
  if (!regexLiterals) return null;
  const end = regexLiteralAt(rawLine, idx, codeBuf, state);
  if (end === null) return null;
  codeBuf.push("/" + " ".repeat(end - idx - 1));
  return end;
}

function stripBraceLine(
  rawLine: string,
  state: StripState,
  backtickEscapes: boolean,
  regexLiterals: boolean,
): readonly [string, string] {
  const codeBuf: string[] = [];
  const commentBuf: string[] = [];
  let idx = 0;
  while (idx < rawLine.length) {
    const ch = rawLine[idx] ?? "";
    const nxt = rawLine[idx + 1] ?? "";
    if (!state.inBlockComment && state.quote === null) {
      if (ch === "/" && nxt === "/") {
        commentBuf.push(rawLine.slice(idx));
        break;
      }
      const nextIdx = tryRegexStep(rawLine, idx, codeBuf, state, regexLiterals);
      if (nextIdx !== null) {
        idx = nextIdx;
        continue;
      }
    }
    const [cOut, mOut, step] = stripLineChar(ch, nxt, state, backtickEscapes);
    codeBuf.push(cOut);
    if (mOut) commentBuf.push(mOut);
    idx += step;
  }
  return finalizeStripLine(codeBuf, commentBuf, state);
}

export function stripBraceSource(
  source: string,
  backtickEscapes: boolean,
  regexLiterals = false,
): readonly [string[], string[]] {
  const codeLines: string[] = [];
  const commentLines: string[] = [];
  const state: StripState = {
    inBlockComment: false,
    quote: null,
    escape: false,
    lastCode: "",
  };
  for (const rawLine of splitLines(source)) {
    const [codeLine, commentLine] = stripBraceLine(
      rawLine,
      state,
      backtickEscapes,
      regexLiterals,
    );
    codeLines.push(codeLine);
    commentLines.push(commentLine);
  }
  return [codeLines, commentLines];
}

function scanBraceDelta(
  slice: string,
  state: { balance: number; seenOpen: boolean },
): boolean {
  for (const ch of slice) {
    if (ch === "{") {
      state.balance += 1;
      state.seenOpen = true;
    } else if (ch === "}") {
      state.balance -= 1;
      if (state.seenOpen && state.balance <= 0) return true;
    }
  }
  return false;
}

export function findBlockEnd(
  codeLines: readonly string[],
  startIdx: number,
  startCol = 0,
): number {
  const state = { balance: 0, seenOpen: false };
  for (let idx = startIdx; idx < codeLines.length; idx += 1) {
    const line = codeLines[idx] ?? "";
    const slice = idx === startIdx ? line.slice(startCol) : line;
    if (scanBraceDelta(slice, state)) return idx;
  }
  return codeLines.length > 0 ? codeLines.length - 1 : startIdx;
}

export function findCallEnd(
  codeLines: readonly string[],
  startIdx: number,
  openCol: number,
): readonly [number, number] {
  let depth = 0;
  for (let idx = startIdx; idx < codeLines.length; idx += 1) {
    const line = codeLines[idx] ?? "";
    const firstCol = idx === startIdx ? openCol : 0;
    for (let col = firstCol; col < line.length; col += 1) {
      const ch = line[col];
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth <= 0) return [idx, col];
      }
    }
  }
  const lastIdx = codeLines.length - 1;
  return [lastIdx, codeLines[lastIdx]?.length ?? 0];
}

function nextCodeChar(
  codeLines: readonly string[],
  startIdx: number,
  startCol: number,
): readonly [number, number] | null {
  let idx = startIdx;
  let col = startCol;
  while (idx < codeLines.length) {
    const line = codeLines[idx] ?? "";
    while (col < line.length) {
      if (!/\s/.test(line[col] ?? "")) return [idx, col];
      col += 1;
    }
    idx += 1;
    col = 0;
  }
  return null;
}

export function findChainedCallEnd(
  codeLines: readonly string[],
  startIdx: number,
  openCol: number,
): number {
  let [endIdx, endCol] = findCallEnd(codeLines, startIdx, openCol);
  let following = nextCodeChar(codeLines, endIdx, endCol + 1);
  while (
    following !== null &&
    (codeLines[following[0]]?.[following[1]] ?? "") === "("
  ) {
    [endIdx, endCol] = findCallEnd(codeLines, following[0], following[1]);
    following = nextCodeChar(codeLines, endIdx, endCol + 1);
  }
  return endIdx;
}
