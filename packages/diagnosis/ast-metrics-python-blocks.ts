/**
 * Python `try`, `with`, `match`, and delimiter-lookahead compound parsers.
 *
 * Used by `ast-metrics-python-parse.ts` and `ast-metrics-python-simple.ts`.
 */

import {
  PySyntaxError,
  type PyExceptHandler,
  type PyExpr,
  type PyMatchCase,
  type PyStmt,
  type PyToken,
} from "./ast-metrics-python-ast";
import { parseExpr, parseExprTupleOrSingle } from "./ast-metrics-python-expr";
import type { PyCursor } from "./ast-metrics-python-tree";

type SuiteParser = (c: PyCursor) => PyStmt[];

const OPEN_BR = new Set(["(", "[", "{"]);
const CLOSE_BR = new Set([")", "]", "}"]);

function bracketDelta(tok: {
  readonly kind: string;
  readonly value: string;
}): number {
  if (tok.kind !== "OP") return 0;
  if (OPEN_BR.has(tok.value)) return 1;
  return CLOSE_BR.has(tok.value) ? -1 : 0;
}

export function skipBracketed(c: PyCursor, open: string, close: string): void {
  c.expect("OP", open);
  let depth = 1;
  while (depth > 0 && !c.at("EOF")) {
    const tok = c.advance();
    if (tok.kind === "OP" && tok.value === open) depth += 1;
    else if (tok.kind === "OP" && tok.value === close) depth -= 1;
  }
  if (depth !== 0) throw new PySyntaxError(`Unclosed '${open}'`);
}

export function skipForTarget(c: PyCursor): void {
  let depth = 0;
  let count = 0;
  while (!c.at("EOF")) {
    const tok = c.peek(0);
    if (depth === 0 && tok.kind === "NAME" && tok.value === "in") {
      if (count === 0) {
        throw new PySyntaxError(`Missing for target at line ${tok.line}`);
      }
      return;
    }
    if (depth === 0 && tok.kind === "NEWLINE") {
      throw new PySyntaxError(`Expected 'in' in for loop at line ${tok.line}`);
    }
    depth += bracketDelta(tok);
    c.advance();
    count += 1;
  }
  throw new PySyntaxError("Unexpected EOF in for target");
}

function lookaheadWithParens(c: PyCursor): boolean {
  let depth = 0;
  for (let offset = 0; ; offset += 1) {
    const tok = c.peek(offset);
    if (tok.kind === "EOF" || tok.kind === "NEWLINE") return false;
    if (tok.kind === "OP" && tok.value === "(") depth += 1;
    else if (tok.kind === "OP" && tok.value === ")") {
      depth -= 1;
      if (depth === 0) return c.peek(offset + 1).value === ":";
    }
  }
}

export function isMatchStmtStart(c: PyCursor): boolean {
  if (!c.at("NAME", "match") || c.peek(1).value === ":") return false;
  let depth = 0;
  for (let offset = 1; ; offset += 1) {
    const tok = c.peek(offset);
    if (tok.kind === "EOF" || tok.kind === "NEWLINE") return false;
    if (depth === 0 && tok.kind === "OP" && tok.value === ":") {
      return c.peek(offset + 1).kind === "NEWLINE";
    }
    depth = Math.max(0, depth + bracketDelta(tok));
  }
}

function isWrappedParens(
  tokens: readonly PyToken[],
  start: number,
  end: number,
): boolean {
  return (
    end - start >= 2 &&
    tokens[start]?.value === "(" &&
    tokens[end - 1]?.value === ")"
  );
}

function isWildcardPattern(tokens: readonly PyToken[]): boolean {
  let start = 0;
  let end = tokens.length;
  while (isWrappedParens(tokens, start, end)) {
    start += 1;
    end -= 1;
  }
  return (
    end - start === 1 &&
    tokens[start]?.kind === "NAME" &&
    tokens[start]?.value === "_"
  );
}

export function lastEndLine(
  stmts: readonly PyStmt[],
  fallback: number,
): number {
  const last = stmts[stmts.length - 1];
  return last ? last.endLine : fallback;
}

function parseTryHandlers(
  c: PyCursor,
  parseSuite: SuiteParser,
): PyExceptHandler[] {
  const handlers: PyExceptHandler[] = [];
  while (c.at("NAME", "except")) {
    const hStart = c.advance();
    c.match("OP", "*");
    const hType = c.at("OP", ":") ? null : parseExpr(c);
    if (hType !== null && c.match("NAME", "as")) c.expect("NAME");
    c.expect("OP", ":");
    const hBody = parseSuite(c);
    handlers.push({
      kind: "ExceptHandler",
      type: hType,
      body: hBody,
      lineno: hStart.line,
      endLine: lastEndLine(hBody, hStart.line),
    });
  }
  return handlers;
}

export function parseTryStmt(c: PyCursor, parseSuite: SuiteParser): PyStmt {
  const start = c.expect("NAME", "try");
  c.expect("OP", ":");
  const body = parseSuite(c);
  const handlers = parseTryHandlers(c, parseSuite);
  let orelse: PyStmt[] = [];
  if (handlers.length > 0 && c.match("NAME", "else")) {
    c.expect("OP", ":");
    orelse = parseSuite(c);
  }
  let finalbody: PyStmt[] = [];
  if (c.match("NAME", "finally")) {
    c.expect("OP", ":");
    finalbody = parseSuite(c);
  }
  if (handlers.length === 0 && finalbody.length === 0) {
    throw new PySyntaxError(
      `try without except or finally at line ${start.line}`,
    );
  }
  const lastHandler = handlers[handlers.length - 1];
  const endLine =
    finalbody.length > 0
      ? lastEndLine(finalbody, start.line)
      : orelse.length > 0
        ? lastEndLine(orelse, start.line)
        : (lastHandler?.endLine ?? lastEndLine(body, start.line));
  return {
    kind: "Try",
    body,
    handlers,
    orelse,
    finalbody,
    lineno: start.line,
    endLine,
  };
}

export function parseWithStmt(c: PyCursor, parseSuite: SuiteParser): PyStmt {
  const start = c.at("NAME", "async") ? c.advance() : c.peek(0);
  c.expect("NAME", "with");
  const items: PyExpr[] = [];
  const hasParen = c.at("OP", "(") && lookaheadWithParens(c);
  if (hasParen) c.advance();
  while (!c.at("EOF")) {
    if (hasParen && c.at("OP", ")")) break;
    items.push(parseExpr(c));
    if (c.match("NAME", "as")) parseExpr(c);
    if (!c.match("OP", ",")) break;
  }
  if (hasParen) c.expect("OP", ")");
  c.expect("OP", ":");
  const body = parseSuite(c);
  return {
    kind: "With",
    items,
    body,
    lineno: start.line,
    endLine: lastEndLine(body, start.line),
  };
}

function isCasePatStop(tok: PyToken, depth: number): boolean {
  if (depth !== 0) return false;
  return (
    (tok.kind === "OP" && tok.value === ":") ||
    (tok.kind === "NAME" && tok.value === "if")
  );
}

function parseMatchCase(c: PyCursor, parseSuite: SuiteParser): PyMatchCase {
  c.expect("NAME", "case");
  const patTokens: PyToken[] = [];
  let depth = 0;
  while (!c.at("EOF") && !isCasePatStop(c.peek(0), depth)) {
    const tok = c.advance();
    depth += bracketDelta(tok);
    patTokens.push(tok);
  }
  const guard = c.match("NAME", "if") ? parseExpr(c) : null;
  c.expect("OP", ":");
  const body = parseSuite(c);
  return { isWildcard: isWildcardPattern(patTokens), guard, body };
}

export function parseMatchStmt(c: PyCursor, parseSuite: SuiteParser): PyStmt {
  const start = c.expect("NAME", "match");
  const subject = parseExprTupleOrSingle(c);
  c.expect("OP", ":");
  c.expect("NEWLINE");
  c.expect("INDENT");
  const cases: PyMatchCase[] = [];
  while (!c.at("DEDENT") && !c.at("EOF")) {
    if (c.match("NEWLINE")) continue;
    cases.push(parseMatchCase(c, parseSuite));
  }
  c.expect("DEDENT");
  const lastCase = cases[cases.length - 1];
  const endLine = lastCase
    ? lastEndLine(lastCase.body, start.line)
    : start.line;
  return { kind: "Match", subject, cases, lineno: start.line, endLine };
}
