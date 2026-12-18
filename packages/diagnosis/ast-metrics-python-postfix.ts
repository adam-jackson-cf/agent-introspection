/**
 * Python primary/atom, f-string expression, subscript, and postfix parsers.
 *
 * Used by `ast-metrics-python-expr.ts`.
 */

import { PySyntaxError, type PyExpr } from "./ast-metrics-python-ast";
import {
  parseBraceExpr,
  parseListExpr,
  parseParenExpr,
} from "./ast-metrics-python-atoms";
import { parseCallArgs } from "./ast-metrics-python-params";
import { tokenizePython } from "./ast-metrics-python-tok";
import { PyCursor, type ExprOps } from "./ast-metrics-python-tree";

const LITERAL_KEYWORDS = new Set(["True", "False", "None"]);

function isSliceStop(c: PyCursor): boolean {
  const t = c.peek(0);
  return (
    t.kind === "OP" && (t.value === ":" || t.value === "," || t.value === "]")
  );
}

function parseSlicePart(c: PyCursor, ops: ExprOps): PyExpr | null {
  const parts: PyExpr[] = [];
  if (!isSliceStop(c)) parts.push(ops.starred(c));
  while (c.match("OP", ":")) {
    if (!isSliceStop(c)) parts.push(ops.expr(c));
  }
  const first = parts[0];
  if (!first) return null;
  if (parts.length === 1) return first;
  const last = parts[parts.length - 1] ?? first;
  return {
    kind: "CompoundExpr",
    children: parts,
    lineno: first.lineno,
    endLine: last.endLine,
  };
}

function parseSubscript(c: PyCursor, ops: ExprOps, target: PyExpr): PyExpr {
  c.expect("OP", "[");
  const children: PyExpr[] = [target];
  while (!c.at("OP", "]") && !c.at("EOF")) {
    const part = parseSlicePart(c, ops);
    if (part) children.push(part);
    if (!c.match("OP", ",")) break;
  }
  const close = c.expect("OP", "]");
  return {
    kind: "CompoundExpr",
    children,
    lineno: target.lineno,
    endLine: close.endLine,
  };
}

function parseFstringExprs(
  snippets: readonly string[],
  ops: ExprOps,
): PyExpr[] {
  const children: PyExpr[] = [];
  for (const snippet of snippets) {
    const subCursor = new PyCursor(tokenizePython(snippet));
    if (subCursor.at("EOF")) continue;
    children.push(ops.starred(subCursor));
    while (
      subCursor.match("OP", ",") &&
      !subCursor.at("NEWLINE") &&
      !subCursor.at("EOF")
    ) {
      children.push(ops.starred(subCursor));
    }
  }
  return children;
}

function parseStringAtom(c: PyCursor, ops: ExprOps): PyExpr {
  const first = c.advance();
  let endLine = first.endLine;
  const snippets: string[] = [...(first.fExprs ?? [])];
  while (c.at("STRING")) {
    const next = c.advance();
    endLine = next.endLine;
    if (next.fExprs) snippets.push(...next.fExprs);
  }
  if (snippets.length === 0) {
    return { kind: "Literal", lineno: first.line, endLine };
  }
  return {
    kind: "CompoundExpr",
    children: parseFstringExprs(snippets, ops),
    lineno: first.line,
    endLine,
  };
}

function parseOpAtom(c: PyCursor, ops: ExprOps): PyExpr | null {
  const tok = c.peek(0);
  if (tok.kind !== "OP") return null;
  if (tok.value === "...") {
    c.advance();
    return { kind: "Ellipsis", lineno: tok.line, endLine: tok.endLine };
  }
  if (tok.value === "(") return parseParenExpr(c, ops);
  if (tok.value === "[") return parseListExpr(c, ops);
  if (tok.value === "{") return parseBraceExpr(c, ops);
  return null;
}

function parseAtom(c: PyCursor, ops: ExprOps): PyExpr {
  const tok = c.peek(0);
  if (tok.kind === "NAME") {
    c.advance();
    return LITERAL_KEYWORDS.has(tok.value)
      ? { kind: "Literal", lineno: tok.line, endLine: tok.endLine }
      : { kind: "Name", id: tok.value, lineno: tok.line, endLine: tok.endLine };
  }
  if (tok.kind === "NUMBER") {
    c.advance();
    return { kind: "Literal", lineno: tok.line, endLine: tok.endLine };
  }
  if (tok.kind === "STRING") return parseStringAtom(c, ops);
  const opAtom = parseOpAtom(c, ops);
  if (opAtom !== null) return opAtom;
  throw new PySyntaxError(
    `Unexpected token ${tok.kind}(${tok.value}) at line ${tok.line}`,
  );
}

export function parsePostfix(c: PyCursor, ops: ExprOps): PyExpr {
  let expr = parseAtom(c, ops);
  while (true) {
    if (c.match("OP", ".")) {
      const attr = c.expect("NAME");
      expr = {
        kind: "Attribute",
        value: expr,
        attr: attr.value,
        lineno: expr.lineno,
        endLine: attr.endLine,
      };
    } else if (c.at("OP", "(")) {
      const [args, keywords, endLine] = parseCallArgs(c, ops);
      expr = {
        kind: "Call",
        func: expr,
        args,
        keywords,
        lineno: expr.lineno,
        endLine,
      };
    } else if (c.at("OP", "[")) {
      expr = parseSubscript(c, ops, expr);
    } else {
      break;
    }
  }
  return expr;
}
