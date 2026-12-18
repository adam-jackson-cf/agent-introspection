/**
 * Python delimited container parsers (parens/tuples, lists, dicts, sets).
 *
 * Used by `ast-metrics-python-postfix.ts`.
 */

import type { PyExpr, PyToken } from "./ast-metrics-python-ast";
import {
  isCompStart,
  parseCompClauses,
  parseYieldExpr,
} from "./ast-metrics-python-params";
import type { ExprOps, PyCursor } from "./ast-metrics-python-tree";

export function parseParenExpr(c: PyCursor, ops: ExprOps): PyExpr {
  const open = c.expect("OP", "(");
  if (c.match("OP", ")")) {
    return {
      kind: "Sequence",
      seqKind: "tuple",
      elts: [],
      lineno: open.line,
      endLine: c.prev().endLine,
    };
  }
  if (c.at("NAME", "yield")) {
    const y = parseYieldExpr(c, ops);
    const close = c.expect("OP", ")");
    return { ...y, lineno: open.line, endLine: close.endLine };
  }
  const first = ops.starred(c);
  if (isCompStart(c)) {
    const gens = parseCompClauses(c, ops);
    const close = c.expect("OP", ")");
    return {
      kind: "Comp",
      elts: [first],
      generators: gens,
      lineno: open.line,
      endLine: close.endLine,
    };
  }
  if (!c.match("OP", ",")) {
    const close = c.expect("OP", ")");
    return { ...first, lineno: open.line, endLine: close.endLine };
  }
  const elts = [first];
  while (!c.at("OP", ")") && !c.at("EOF")) {
    elts.push(ops.starred(c));
    if (!c.match("OP", ",")) break;
  }
  const close = c.expect("OP", ")");
  return {
    kind: "Sequence",
    seqKind: "tuple",
    elts,
    lineno: open.line,
    endLine: close.endLine,
  };
}

export function parseListExpr(c: PyCursor, ops: ExprOps): PyExpr {
  const open = c.expect("OP", "[");
  if (c.match("OP", "]")) {
    return {
      kind: "Sequence",
      seqKind: "list",
      elts: [],
      lineno: open.line,
      endLine: c.prev().endLine,
    };
  }
  const first = ops.starred(c);
  if (isCompStart(c)) {
    const gens = parseCompClauses(c, ops);
    const close = c.expect("OP", "]");
    return {
      kind: "Comp",
      elts: [first],
      generators: gens,
      lineno: open.line,
      endLine: close.endLine,
    };
  }
  const elts = [first];
  while (c.match("OP", ",")) {
    if (c.at("OP", "]")) break;
    elts.push(ops.starred(c));
  }
  const close = c.expect("OP", "]");
  return {
    kind: "Sequence",
    seqKind: "list",
    elts,
    lineno: open.line,
    endLine: close.endLine,
  };
}

function parseDictRest(
  c: PyCursor,
  ops: ExprOps,
  open: PyToken,
  firstChildren: PyExpr[],
): PyExpr {
  const children = [...firstChildren];
  while (c.match("OP", ",")) {
    if (c.at("OP", "}")) break;
    if (c.match("OP", "**")) {
      children.push(ops.expr(c));
    } else {
      children.push(ops.expr(c));
      c.expect("OP", ":");
      children.push(ops.expr(c));
    }
  }
  const close = c.expect("OP", "}");
  return {
    kind: "CompoundExpr",
    children,
    lineno: open.line,
    endLine: close.endLine,
  };
}

export function parseBraceExpr(c: PyCursor, ops: ExprOps): PyExpr {
  const open = c.expect("OP", "{");
  if (c.match("OP", "}")) {
    return {
      kind: "CompoundExpr",
      children: [],
      lineno: open.line,
      endLine: c.prev().endLine,
    };
  }
  if (c.match("OP", "**")) {
    return parseDictRest(c, ops, open, [ops.expr(c)]);
  }
  const first = ops.starred(c);
  if (c.match("OP", ":")) {
    const val = ops.expr(c);
    if (isCompStart(c)) {
      const gens = parseCompClauses(c, ops);
      const close = c.expect("OP", "}");
      return {
        kind: "Comp",
        elts: [first, val],
        generators: gens,
        lineno: open.line,
        endLine: close.endLine,
      };
    }
    return parseDictRest(c, ops, open, [first, val]);
  }
  if (isCompStart(c)) {
    const gens = parseCompClauses(c, ops);
    const close = c.expect("OP", "}");
    return {
      kind: "Comp",
      elts: [first],
      generators: gens,
      lineno: open.line,
      endLine: close.endLine,
    };
  }
  const elts = [first];
  while (c.match("OP", ",")) {
    if (c.at("OP", "}")) break;
    elts.push(ops.starred(c));
  }
  const close = c.expect("OP", "}");
  return {
    kind: "Sequence",
    seqKind: "set",
    elts,
    lineno: open.line,
    endLine: close.endLine,
  };
}
