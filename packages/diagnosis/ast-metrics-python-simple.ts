/**
 * Python simple-statement parsers (imports, returns, asserts, assignments, etc.).
 *
 * Used by `ast-metrics-python-parse.ts`.
 */

import {
  PySyntaxError,
  type PyAlias,
  type PyExpr,
  type PyStmt,
} from "./ast-metrics-python-ast";
import { skipBracketed } from "./ast-metrics-python-blocks";
import {
  EXPR_OPS,
  parseExpr,
  parseExprTupleOrSingle,
} from "./ast-metrics-python-expr";
import { parseYieldExpr } from "./ast-metrics-python-params";
import type { PyCursor } from "./ast-metrics-python-tree";

const AUG_ASSIGN_OPS = new Set([
  "+=",
  "-=",
  "*=",
  "/=",
  "//=",
  "%=",
  "**=",
  "&=",
  "|=",
  "^=",
  ">>=",
  "<<=",
  "@=",
]);

function isSimpleStmtEnd(c: PyCursor): boolean {
  const t = c.peek(0);
  return (
    t.kind === "NEWLINE" ||
    t.kind === "EOF" ||
    (t.kind === "OP" && t.value === ";")
  );
}

function parseDottedName(c: PyCursor): string {
  const parts = [c.expect("NAME").value];
  while (c.match("OP", ".")) parts.push(c.expect("NAME").value);
  return parts.join(".");
}

function parseImportStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "import");
  const names: PyAlias[] = [];
  do {
    const name = parseDottedName(c);
    const asname = c.match("NAME", "as") ? c.expect("NAME").value : null;
    names.push({ name, asname });
  } while (c.match("OP", ","));
  return {
    kind: "Import",
    names,
    lineno: start.line,
    endLine: c.prev().endLine,
  };
}

function parseImportFromNames(c: PyCursor): PyAlias[] {
  if (c.match("OP", "*")) return [{ name: "*", asname: null }];
  const parens = c.match("OP", "(");
  const names: PyAlias[] = [];
  while (!c.at("EOF")) {
    if (parens && c.at("OP", ")")) break;
    const name = c.expect("NAME").value;
    const asname = c.match("NAME", "as") ? c.expect("NAME").value : null;
    names.push({ name, asname });
    if (!c.match("OP", ",")) break;
  }
  if (parens) c.expect("OP", ")");
  if (names.length === 0) {
    throw new PySyntaxError(`Empty from-import at line ${c.peek(0).line}`);
  }
  return names;
}

function parseImportFromStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "from");
  let level = 0;
  while (true) {
    if (c.match("OP", "...")) level += 3;
    else if (c.match("OP", ".")) level += 1;
    else break;
  }
  const module =
    c.at("NAME") && !c.at("NAME", "import") ? parseDottedName(c) : null;
  c.expect("NAME", "import");
  const names = parseImportFromNames(c);
  return {
    kind: "ImportFrom",
    level,
    module,
    names,
    lineno: start.line,
    endLine: c.prev().endLine,
  };
}

function parseReturnStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "return");
  const value = isSimpleStmtEnd(c) ? null : parseExprTupleOrSingle(c);
  return {
    kind: "Return",
    value,
    lineno: start.line,
    endLine: value?.endLine ?? start.endLine,
  };
}

function parseAssertStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "assert");
  const test = parseExpr(c);
  const msg = c.match("OP", ",") ? parseExpr(c) : null;
  return {
    kind: "Assert",
    test,
    msg,
    lineno: start.line,
    endLine: msg?.endLine ?? test.endLine,
  };
}

function parseRaiseStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "raise");
  const exprs: PyExpr[] = [];
  if (!isSimpleStmtEnd(c)) {
    exprs.push(parseExpr(c));
    if (c.match("NAME", "from")) exprs.push(parseExpr(c));
  }
  return {
    kind: "SimpleStmt",
    exprs,
    lineno: start.line,
    endLine: c.prev().endLine,
  };
}

function parseNameListStmt(c: PyCursor): PyStmt {
  const start = c.advance();
  c.expect("NAME");
  while (c.match("OP", ",")) c.expect("NAME");
  return {
    kind: "SimpleStmt",
    exprs: [],
    lineno: start.line,
    endLine: c.prev().endLine,
  };
}

function isTypeAliasStmt(c: PyCursor): boolean {
  if (!c.at("NAME", "type") || c.peek(1).kind !== "NAME") return false;
  const third = c.peek(2);
  return third.kind === "OP" && (third.value === "=" || third.value === "[");
}

function parseTypeAliasStmt(c: PyCursor): PyStmt {
  const start = c.expect("NAME", "type");
  c.expect("NAME");
  if (c.at("OP", "[")) skipBracketed(c, "[", "]");
  c.expect("OP", "=");
  const value = parseExpr(c);
  return {
    kind: "SimpleStmt",
    exprs: [value],
    lineno: start.line,
    endLine: value.endLine,
  };
}

function parseRhsValue(c: PyCursor): PyExpr {
  return c.at("NAME", "yield")
    ? parseYieldExpr(c, EXPR_OPS)
    : parseExprTupleOrSingle(c);
}

function parseAnnAssignStmt(c: PyCursor, target: PyExpr): PyStmt {
  const annotation = parseExpr(c);
  const value = c.match("OP", "=") ? parseRhsValue(c) : null;
  return {
    kind: "AnnAssign",
    target,
    annotation,
    value,
    lineno: target.lineno,
    endLine: value?.endLine ?? annotation.endLine,
  };
}

function parseExprOrAssignStmt(c: PyCursor): PyStmt {
  if (c.at("NAME", "yield")) {
    const y = parseYieldExpr(c, EXPR_OPS);
    return { kind: "ExprStmt", value: y, lineno: y.lineno, endLine: y.endLine };
  }
  const first = parseExprTupleOrSingle(c);
  if (c.match("OP", ":")) return parseAnnAssignStmt(c, first);
  if (c.at("OP", "=")) {
    const chain: PyExpr[] = [first];
    while (c.match("OP", "=")) chain.push(parseRhsValue(c));
    const value = chain.pop() ?? first;
    return {
      kind: "Assign",
      targets: chain,
      value,
      lineno: first.lineno,
      endLine: value.endLine,
    };
  }
  if (c.peek(0).kind === "OP" && AUG_ASSIGN_OPS.has(c.peek(0).value)) {
    c.advance();
    const rhs = parseRhsValue(c);
    return {
      kind: "SimpleStmt",
      exprs: [first, rhs],
      lineno: first.lineno,
      endLine: rhs.endLine,
    };
  }
  return {
    kind: "ExprStmt",
    value: first,
    lineno: first.lineno,
    endLine: first.endLine,
  };
}

const SIMPLE_KEYWORD_PARSERS: Readonly<
  Record<string, (c: PyCursor) => PyStmt>
> = {
  pass: (c) => {
    const t = c.advance();
    return { kind: "Pass", lineno: t.line, endLine: t.endLine };
  },
  break: (c) => {
    const t = c.advance();
    return {
      kind: "SimpleStmt",
      exprs: [],
      lineno: t.line,
      endLine: t.endLine,
    };
  },
  continue: (c) => {
    const t = c.advance();
    return {
      kind: "SimpleStmt",
      exprs: [],
      lineno: t.line,
      endLine: t.endLine,
    };
  },
  return: parseReturnStmt,
  assert: parseAssertStmt,
  import: parseImportStmt,
  from: parseImportFromStmt,
  raise: parseRaiseStmt,
  del: (c) => {
    const t = c.advance();
    const target = parseExprTupleOrSingle(c);
    return {
      kind: "SimpleStmt",
      exprs: [target],
      lineno: t.line,
      endLine: target.endLine,
    };
  },
  global: parseNameListStmt,
  nonlocal: parseNameListStmt,
};

function parseSingleSimpleStmt(c: PyCursor): PyStmt {
  const tok = c.peek(0);
  if (tok.kind === "NAME") {
    const handler = SIMPLE_KEYWORD_PARSERS[tok.value];
    if (handler) return handler(c);
    if (isTypeAliasStmt(c)) return parseTypeAliasStmt(c);
  }
  return parseExprOrAssignStmt(c);
}

export function parseSimpleStmtLine(c: PyCursor): PyStmt[] {
  const stmts: PyStmt[] = [parseSingleSimpleStmt(c)];
  while (c.match("OP", ";")) {
    if (c.at("NEWLINE") || c.at("EOF")) break;
    stmts.push(parseSingleSimpleStmt(c));
  }
  if (!c.at("EOF")) c.expect("NEWLINE");
  return stmts;
}
