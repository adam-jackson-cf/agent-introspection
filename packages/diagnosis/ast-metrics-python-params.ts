/**
 * Python comprehension, yield, call-argument, and parameter-list parsers.
 *
 * Used by `ast-metrics-python-atoms.ts`, `ast-metrics-python-postfix.ts`,
 * `ast-metrics-python-expr.ts`, and `ast-metrics-python-simple.ts`.
 */

import {
  PySyntaxError,
  type PyArguments,
  type PyComprehension,
  type PyExpr,
  type PyToken,
} from "./ast-metrics-python-ast";
import type { ExprOps, PyCursor } from "./ast-metrics-python-tree";

const OPEN_DELIMS = new Set(["(", "[", "{"]);
const CLOSE_DELIMS = new Set([")", "]", "}"]);
const YIELD_STOPS = new Set([")", ";", ","]);

export function isCompStart(c: PyCursor): boolean {
  return (
    c.at("NAME", "for") ||
    (c.at("NAME", "async") &&
      c.peek(1).kind === "NAME" &&
      c.peek(1).value === "for")
  );
}

function stepCompTargetDepth(tok: PyToken, depth: number): number {
  if (tok.kind === "OP" && OPEN_DELIMS.has(tok.value)) return depth + 1;
  if (tok.kind === "OP" && CLOSE_DELIMS.has(tok.value)) {
    if (depth === 0) {
      throw new PySyntaxError(
        `Unexpected '${tok.value}' in comprehension target`,
      );
    }
    return depth - 1;
  }
  if (depth === 0 && (tok.kind === "NEWLINE" || tok.kind === "DEDENT")) {
    throw new PySyntaxError(
      `Unexpected newline in comprehension target at line ${tok.line}`,
    );
  }
  return depth;
}

function skipCompTarget(c: PyCursor): void {
  let depth = 0;
  let count = 0;
  while (!c.at("EOF")) {
    const tok = c.peek(0);
    if (depth === 0 && tok.kind === "NAME" && tok.value === "in") {
      if (count === 0) {
        throw new PySyntaxError(
          `Missing target before 'in' at line ${tok.line}`,
        );
      }
      return;
    }
    depth = stepCompTargetDepth(tok, depth);
    c.advance();
    count += 1;
  }
  throw new PySyntaxError("Unexpected EOF in comprehension target");
}

export function parseCompClauses(c: PyCursor, ops: ExprOps): PyComprehension[] {
  const gens: PyComprehension[] = [];
  while (isCompStart(c)) {
    c.match("NAME", "async");
    c.expect("NAME", "for");
    skipCompTarget(c);
    c.expect("NAME", "in");
    const iter = ops.or(c);
    const ifs: PyExpr[] = [];
    while (c.match("NAME", "if")) ifs.push(ops.or(c));
    gens.push({ iter, ifs });
  }
  return gens;
}

function isYieldEnd(tok: PyToken, includeComma: boolean): boolean {
  if (tok.kind === "NEWLINE" || tok.kind === "EOF") return true;
  if (tok.kind !== "OP") return false;
  return includeComma
    ? YIELD_STOPS.has(tok.value)
    : tok.value === ")" || tok.value === ";";
}

export function parseYieldExpr(c: PyCursor, ops: ExprOps): PyExpr {
  const start = c.expect("NAME", "yield");
  if (c.match("NAME", "from")) {
    const val = ops.expr(c);
    return {
      kind: "CompoundExpr",
      children: [val],
      lineno: start.line,
      endLine: val.endLine,
    };
  }
  if (isYieldEnd(c.peek(0), true)) {
    return {
      kind: "CompoundExpr",
      children: [],
      lineno: start.line,
      endLine: start.endLine,
    };
  }
  const children = [ops.starred(c)];
  while (c.match("OP", ",") && !isYieldEnd(c.peek(0), false)) {
    children.push(ops.starred(c));
  }
  return {
    kind: "CompoundExpr",
    children,
    lineno: start.line,
    endLine: c.prev().endLine,
  };
}

export function parseCallArgs(
  c: PyCursor,
  ops: ExprOps,
): readonly [PyExpr[], PyExpr[], number] {
  c.expect("OP", "(");
  const args: PyExpr[] = [];
  const keywords: PyExpr[] = [];
  while (!c.at("OP", ")") && !c.at("EOF")) {
    if (c.match("OP", "**")) {
      keywords.push(ops.expr(c));
    } else if (
      c.peek(0).kind === "NAME" &&
      c.peek(1).kind === "OP" &&
      c.peek(1).value === "="
    ) {
      c.advance();
      c.advance();
      keywords.push(ops.expr(c));
    } else {
      let arg = ops.starred(c);
      if (isCompStart(c)) {
        const gens = parseCompClauses(c, ops);
        arg = {
          kind: "Comp",
          elts: [arg],
          generators: gens,
          lineno: arg.lineno,
          endLine: c.prev().endLine,
        };
      }
      args.push(arg);
    }
    if (!c.match("OP", ",")) break;
  }
  const close = c.expect("OP", ")");
  return [args, keywords, close.endLine];
}

interface ParamAcc {
  posonlyargs: string[];
  args: string[];
  kwonlyargs: string[];
  vararg: string | null;
  kwarg: string | null;
  exprs: PyExpr[];
  seenStar: boolean;
}

function parseOptionalAnnot(
  c: PyCursor,
  ops: ExprOps,
  acc: ParamAcc,
  allowAnnot: boolean,
): void {
  if (allowAnnot && c.match("OP", ":")) acc.exprs.push(ops.expr(c));
}

function parseStarParam(
  c: PyCursor,
  ops: ExprOps,
  acc: ParamAcc,
  allowAnnot: boolean,
): void {
  acc.seenStar = true;
  if (!c.at("NAME")) return;
  acc.vararg = c.advance().value;
  parseOptionalAnnot(c, ops, acc, allowAnnot);
}

function parseSingleParam(
  c: PyCursor,
  ops: ExprOps,
  acc: ParamAcc,
  allowAnnot: boolean,
): void {
  if (c.match("OP", "/")) {
    acc.posonlyargs.push(...acc.args);
    acc.args = [];
    return;
  }
  if (c.match("OP", "**")) {
    acc.kwarg = c.expect("NAME").value;
    parseOptionalAnnot(c, ops, acc, allowAnnot);
    return;
  }
  if (c.match("OP", "*")) {
    parseStarParam(c, ops, acc, allowAnnot);
    return;
  }
  const name = c.expect("NAME").value;
  (acc.seenStar ? acc.kwonlyargs : acc.args).push(name);
  parseOptionalAnnot(c, ops, acc, allowAnnot);
  if (c.match("OP", "=")) acc.exprs.push(ops.expr(c));
}

export function parseParameters(
  c: PyCursor,
  ops: ExprOps,
  endDelim: ")" | ":",
): PyArguments {
  const allowAnnot = endDelim === ")";
  const acc: ParamAcc = {
    posonlyargs: [],
    args: [],
    kwonlyargs: [],
    vararg: null,
    kwarg: null,
    exprs: [],
    seenStar: false,
  };
  while (!c.at("OP", endDelim) && !c.at("EOF")) {
    parseSingleParam(c, ops, acc, allowAnnot);
    if (!c.match("OP", ",")) break;
  }
  c.expect("OP", endDelim);
  return {
    posonlyargs: acc.posonlyargs,
    args: acc.args,
    kwonlyargs: acc.kwonlyargs,
    vararg: acc.vararg,
    kwarg: acc.kwarg,
    exprs: acc.exprs,
  };
}
