/**
 * Python compound-statement and module recursive-descent parser.
 *
 * Parses Python 3.12 modules into compact AST nodes with accurate line numbers
 * and syntax-error rejection.
 */

import {
  PySyntaxError,
  type PyExpr,
  type PyModule,
  type PyStmt,
} from "./ast-metrics-python-ast";
import {
  isMatchStmtStart,
  lastEndLine,
  parseMatchStmt,
  parseTryStmt,
  parseWithStmt,
  skipBracketed,
  skipForTarget,
} from "./ast-metrics-python-blocks";
import {
  parseClassCallArgs,
  parseExpr,
  parseExprTupleOrSingle,
  parseFuncParameters,
} from "./ast-metrics-python-expr";
import { parseSimpleStmtLine } from "./ast-metrics-python-simple";
import { tokenizePython } from "./ast-metrics-python-tok";
import { PyCursor } from "./ast-metrics-python-tree";

function parseSuite(c: PyCursor): PyStmt[] {
  if (!c.match("NEWLINE")) return parseSimpleStmtLine(c);
  c.expect("INDENT");
  const stmts: PyStmt[] = [];
  while (!c.at("DEDENT") && !c.at("EOF")) {
    if (c.match("NEWLINE")) continue;
    stmts.push(...parseStatement(c));
  }
  c.expect("DEDENT");
  if (stmts.length === 0) {
    throw new PySyntaxError(`Empty indented block at line ${c.peek(0).line}`);
  }
  return stmts;
}

function parseDecorators(c: PyCursor): readonly [PyExpr[], number[]] {
  const decorators: PyExpr[] = [];
  const lines: number[] = [];
  while (c.match("OP", "@")) {
    const expr = parseExpr(c);
    decorators.push(expr);
    lines.push(expr.lineno);
    c.expect("NEWLINE");
  }
  return [decorators, lines];
}

function parseFunctionDef(
  c: PyCursor,
  decorators: readonly PyExpr[],
  decoratorLines: readonly number[],
): PyStmt {
  const isAsync = c.at("NAME", "async");
  const start = isAsync ? c.advance() : c.peek(0);
  c.expect("NAME", "def");
  const name = c.expect("NAME").value;
  if (c.at("OP", "[")) skipBracketed(c, "[", "]");
  const args = parseFuncParameters(c);
  const returns = c.match("OP", "->") ? parseExpr(c) : null;
  c.expect("OP", ":");
  const body = parseSuite(c);
  return {
    kind: "FunctionDef",
    isAsync,
    name,
    args,
    body,
    decorators,
    decoratorLines,
    returns,
    lineno: start.line,
    endLine: lastEndLine(body, start.line),
  };
}

function parseClassDef(
  c: PyCursor,
  decorators: readonly PyExpr[],
  decoratorLines: readonly number[],
): PyStmt {
  const start = c.expect("NAME", "class");
  const name = c.expect("NAME").value;
  if (c.at("OP", "[")) skipBracketed(c, "[", "]");
  const [bases, keywords] = c.at("OP", "(") ? parseClassCallArgs(c) : [[], []];
  c.expect("OP", ":");
  const body = parseSuite(c);
  return {
    kind: "ClassDef",
    name,
    bases,
    keywords,
    body,
    decorators,
    decoratorLines,
    lineno: start.line,
    endLine: lastEndLine(body, start.line),
  };
}

function parseIfStmt(c: PyCursor): PyStmt {
  const start = c.advance();
  const test = parseExpr(c);
  c.expect("OP", ":");
  const body = parseSuite(c);
  let orelse: PyStmt[] = [];
  if (c.at("NAME", "elif")) {
    orelse = [parseIfStmt(c)];
  } else if (c.match("NAME", "else")) {
    c.expect("OP", ":");
    orelse = parseSuite(c);
  }
  const endLine =
    orelse.length > 0
      ? lastEndLine(orelse, start.line)
      : lastEndLine(body, start.line);
  return { kind: "If", test, body, orelse, lineno: start.line, endLine };
}

function parseForStmt(c: PyCursor): PyStmt {
  const start = c.at("NAME", "async") ? c.advance() : c.peek(0);
  c.expect("NAME", "for");
  skipForTarget(c);
  c.expect("NAME", "in");
  const header = parseExprTupleOrSingle(c);
  c.expect("OP", ":");
  const body = parseSuite(c);
  let orelse: PyStmt[] = [];
  if (c.match("NAME", "else")) {
    c.expect("OP", ":");
    orelse = parseSuite(c);
  }
  const endLine =
    orelse.length > 0
      ? lastEndLine(orelse, start.line)
      : lastEndLine(body, start.line);
  return {
    kind: "Loop",
    isWhile: false,
    header,
    body,
    orelse,
    lineno: start.line,
    endLine,
  };
}

function parseWhileStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "while");
  const header = parseExpr(c);
  c.expect("OP", ":");
  const body = parseSuite(c);
  let orelse: PyStmt[] = [];
  if (c.match("NAME", "else")) {
    c.expect("OP", ":");
    orelse = parseSuite(c);
  }
  const endLine =
    orelse.length > 0
      ? lastEndLine(orelse, start.line)
      : lastEndLine(body, start.line);
  return {
    kind: "Loop",
    isWhile: true,
    header,
    body,
    orelse,
    lineno: start.line,
    endLine,
  };
}

function parseDecoratedStmt(c: PyCursor): PyStmt {
  const [decorators, decoratorLines] = parseDecorators(c);
  if (
    c.at("NAME", "def") ||
    (c.at("NAME", "async") && c.peek(1).value === "def")
  ) {
    return parseFunctionDef(c, decorators, decoratorLines);
  }
  if (c.at("NAME", "class"))
    return parseClassDef(c, decorators, decoratorLines);
  throw new PySyntaxError(
    `Expected def or class after decorator at line ${c.peek(0).line}`,
  );
}

const COMPOUND_PARSERS: Readonly<Record<string, (c: PyCursor) => PyStmt>> = {
  def: (c) => parseFunctionDef(c, [], []),
  class: (c) => parseClassDef(c, [], []),
  if: parseIfStmt,
  for: parseForStmt,
  while: parseWhileStmt,
  try: (c) => parseTryStmt(c, parseSuite),
  with: (c) => parseWithStmt(c, parseSuite),
};

const ASYNC_PARSERS: Readonly<Record<string, (c: PyCursor) => PyStmt>> = {
  def: (c) => parseFunctionDef(c, [], []),
  for: parseForStmt,
  with: (c) => parseWithStmt(c, parseSuite),
};

function parseCompoundByName(c: PyCursor, word: string): PyStmt | null {
  const direct = COMPOUND_PARSERS[word];
  if (direct) return direct(c);
  if (word === "async") {
    const asyncHandler = ASYNC_PARSERS[c.peek(1).value];
    if (asyncHandler) return asyncHandler(c);
  }
  return null;
}

function parseStatement(c: PyCursor): PyStmt[] {
  if (c.at("OP", "@")) return [parseDecoratedStmt(c)];
  const tok = c.peek(0);
  if (tok.kind === "NAME") {
    const compound = parseCompoundByName(c, tok.value);
    if (compound !== null) return [compound];
    if (isMatchStmtStart(c)) return [parseMatchStmt(c, parseSuite)];
  }
  return parseSimpleStmtLine(c);
}

export function parsePythonModule(source: string): PyModule {
  const tokens = tokenizePython(source);
  const c = new PyCursor(tokens);
  const body: PyStmt[] = [];
  while (!c.at("EOF")) {
    if (c.match("NEWLINE")) continue;
    body.push(...parseStatement(c));
  }
  return { kind: "Module", body };
}
