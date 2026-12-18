/**
 * Python recursive-descent expression parser (precedence climbing).
 *
 * Produces accurate BoolOp, IfExp, Comp, Lambda, Call, Attribute, Name,
 * Sequence, and Ellipsis nodes matching CPython `ast`.
 */

import type { PyArguments, PyExpr } from "./ast-metrics-python-ast";
import { parseCallArgs, parseParameters } from "./ast-metrics-python-params";
import { parsePostfix } from "./ast-metrics-python-postfix";
import type { ExprOps, PyCursor } from "./ast-metrics-python-tree";

const COMPARE_OPS = new Set(["==", "!=", "<", "<=", ">", ">="]);
const UNARY_OPS = new Set(["+", "-", "~"]);
const BINOP_PREC: Readonly<Record<string, number>> = {
  "|": 1,
  "^": 2,
  "&": 3,
  "<<": 4,
  ">>": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "@": 6,
  "/": 6,
  "//": 6,
  "%": 6,
};

export const EXPR_OPS: ExprOps = {
  expr: (c) => parseExpr(c),
  or: (c) => parseOr(c),
  starred: (c) => parseStarredExpr(c),
};

function parseAwaitOrPrimary(c: PyCursor): PyExpr {
  if (c.at("NAME", "await")) {
    const start = c.advance();
    const inner = parsePostfix(c, EXPR_OPS);
    return {
      kind: "CompoundExpr",
      children: [inner],
      lineno: start.line,
      endLine: inner.endLine,
    };
  }
  return parsePostfix(c, EXPR_OPS);
}

function parsePower(c: PyCursor): PyExpr {
  const left = parseAwaitOrPrimary(c);
  if (c.match("OP", "**")) {
    const right = parseUnary(c);
    return {
      kind: "CompoundExpr",
      children: [left, right],
      lineno: left.lineno,
      endLine: right.endLine,
    };
  }
  return left;
}

function parseUnary(c: PyCursor): PyExpr {
  const tok = c.peek(0);
  if (tok.kind === "OP" && UNARY_OPS.has(tok.value)) {
    c.advance();
    const operand = parseUnary(c);
    return {
      kind: "CompoundExpr",
      children: [operand],
      lineno: tok.line,
      endLine: operand.endLine,
    };
  }
  return parsePower(c);
}

function parseBinOp(c: PyCursor, minPrec: number): PyExpr {
  let left = parseUnary(c);
  while (true) {
    const tok = c.peek(0);
    const prec = tok.kind === "OP" ? BINOP_PREC[tok.value] : undefined;
    if (prec === undefined || prec < minPrec) break;
    c.advance();
    const right = parseBinOp(c, prec + 1);
    left = {
      kind: "CompoundExpr",
      children: [left, right],
      lineno: left.lineno,
      endLine: right.endLine,
    };
  }
  return left;
}

function matchCompareOp(c: PyCursor): boolean {
  const tok = c.peek(0);
  if ((tok.kind === "OP" && COMPARE_OPS.has(tok.value)) || c.at("NAME", "in")) {
    c.advance();
    return true;
  }
  if (c.match("NAME", "is")) {
    c.match("NAME", "not");
    return true;
  }
  if (
    c.at("NAME", "not") &&
    c.peek(1).kind === "NAME" &&
    c.peek(1).value === "in"
  ) {
    c.advance();
    c.advance();
    return true;
  }
  return false;
}

function parseCompare(c: PyCursor): PyExpr {
  const first = parseBinOp(c, 1);
  const children: PyExpr[] = [first];
  while (matchCompareOp(c)) children.push(parseBinOp(c, 1));
  if (children.length === 1) return first;
  const last = children[children.length - 1];
  return {
    kind: "CompoundExpr",
    children,
    lineno: first.lineno,
    endLine: last?.endLine ?? first.endLine,
  };
}

function parseNot(c: PyCursor): PyExpr {
  if (c.at("NAME", "not")) {
    const start = c.advance();
    const operand = parseNot(c);
    return {
      kind: "CompoundExpr",
      children: [operand],
      lineno: start.line,
      endLine: operand.endLine,
    };
  }
  return parseCompare(c);
}

function parseAnd(c: PyCursor): PyExpr {
  const first = parseNot(c);
  const values: PyExpr[] = [first];
  while (c.match("NAME", "and")) values.push(parseNot(c));
  if (values.length === 1) return first;
  const last = values[values.length - 1];
  return {
    kind: "BoolOp",
    op: "and",
    values,
    lineno: first.lineno,
    endLine: last?.endLine ?? first.endLine,
  };
}

export function parseOr(c: PyCursor): PyExpr {
  const first = parseAnd(c);
  const values: PyExpr[] = [first];
  while (c.match("NAME", "or")) values.push(parseAnd(c));
  if (values.length === 1) return first;
  const last = values[values.length - 1];
  return {
    kind: "BoolOp",
    op: "or",
    values,
    lineno: first.lineno,
    endLine: last?.endLine ?? first.endLine,
  };
}

function parseLambda(c: PyCursor): PyExpr {
  const start = c.expect("NAME", "lambda");
  const args = parseParameters(c, EXPR_OPS, ":");
  const body = parseExpr(c);
  return {
    kind: "Lambda",
    args,
    body,
    lineno: start.line,
    endLine: body.endLine,
  };
}

export function parseExpr(c: PyCursor): PyExpr {
  if (c.at("NAME", "lambda")) return parseLambda(c);
  const left = parseOr(c);
  if (c.match("OP", ":=")) {
    const right = parseExpr(c);
    return {
      kind: "CompoundExpr",
      children: [left, right],
      lineno: left.lineno,
      endLine: right.endLine,
    };
  }
  if (c.match("NAME", "if")) {
    const test = parseOr(c);
    c.expect("NAME", "else");
    const orelse = parseExpr(c);
    return {
      kind: "IfExp",
      test,
      body: left,
      orelse,
      lineno: left.lineno,
      endLine: orelse.endLine,
    };
  }
  return left;
}

export function parseStarredExpr(c: PyCursor): PyExpr {
  if (c.at("OP", "*")) {
    const star = c.advance();
    const inner = parseExpr(c);
    return {
      kind: "CompoundExpr",
      children: [inner],
      lineno: star.line,
      endLine: inner.endLine,
    };
  }
  return parseExpr(c);
}

export function parseFuncParameters(c: PyCursor): PyArguments {
  c.expect("OP", "(");
  return parseParameters(c, EXPR_OPS, ")");
}

export function parseClassCallArgs(c: PyCursor): readonly [PyExpr[], PyExpr[]] {
  const [bases, keywords] = parseCallArgs(c, EXPR_OPS);
  return [bases, keywords];
}

function isTupleStop(c: PyCursor): boolean {
  const tok = c.peek(0);
  return (
    tok.kind === "NEWLINE" ||
    tok.kind === "EOF" ||
    (tok.kind === "OP" &&
      (tok.value === ";" || tok.value === "=" || tok.value === ":"))
  );
}

export function parseExprTupleOrSingle(c: PyCursor): PyExpr {
  const first = parseStarredExpr(c);
  if (!c.match("OP", ",")) return first;
  const elts = [first];
  while (!isTupleStop(c)) {
    elts.push(parseStarredExpr(c));
    if (!c.match("OP", ",")) break;
  }
  return {
    kind: "Sequence",
    seqKind: "tuple",
    elts,
    lineno: first.lineno,
    endLine: c.prev().endLine,
  };
}
