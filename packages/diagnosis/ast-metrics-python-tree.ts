/**
 * Python AST child-node accessors, tree walker, and token cursor.
 *
 * Mirrors CPython `ast.iter_child_nodes()` and `ast.walk()`.
 */

import {
  PySyntaxError,
  type PyExpr,
  type PyNode,
  type PyStmt,
  type PyToken,
} from "./ast-metrics-python-ast";

export class PyCursor {
  readonly tokens: readonly PyToken[];
  pos = 0;

  constructor(tokens: readonly PyToken[]) {
    this.tokens = tokens;
  }

  peek(offset = 0): PyToken {
    const tok = this.tokens[this.pos + offset];
    if (tok) return tok;
    const last = this.tokens[this.tokens.length - 1];
    return last ?? { kind: "EOF", value: "", line: 1, endLine: 1 };
  }

  prev(): PyToken {
    return this.tokens[Math.max(0, this.pos - 1)] ?? this.peek(0);
  }

  advance(): PyToken {
    const tok = this.peek(0);
    if (tok.kind !== "EOF") this.pos += 1;
    return tok;
  }

  at(kind: PyToken["kind"], value?: string): boolean {
    const tok = this.peek(0);
    if (tok.kind !== kind) return false;
    return value === undefined || tok.value === value;
  }

  match(kind: PyToken["kind"], value?: string): boolean {
    if (!this.at(kind, value)) return false;
    this.advance();
    return true;
  }

  expect(kind: PyToken["kind"], value?: string): PyToken {
    const tok = this.peek(0);
    if (tok.kind !== kind || (value !== undefined && tok.value !== value)) {
      throw new PySyntaxError(
        `Expected ${value ?? kind} but got ${tok.kind}(${tok.value}) at line ${tok.line}`,
      );
    }
    return this.advance();
  }
}

export interface ExprOps {
  readonly expr: (c: PyCursor) => PyExpr;
  readonly or: (c: PyCursor) => PyExpr;
  readonly starred: (c: PyCursor) => PyExpr;
}

const EXPR_KINDS = new Set([
  "Name",
  "Attribute",
  "Call",
  "BoolOp",
  "IfExp",
  "Comp",
  "Lambda",
  "Sequence",
  "Ellipsis",
  "Literal",
  "CompoundExpr",
]);

export function isExprNode(node: PyNode): node is PyExpr {
  return EXPR_KINDS.has(node.kind);
}

function compChildren(expr: Extract<PyExpr, { kind: "Comp" }>): PyExpr[] {
  const out: PyExpr[] = [...expr.elts];
  for (const gen of expr.generators) out.push(gen.iter, ...gen.ifs);
  return out;
}

const EXPR_CHILD_GETTERS: {
  readonly [K in PyExpr["kind"]]: (e: Extract<PyExpr, { kind: K }>) => PyExpr[];
} = {
  Name: () => [],
  Ellipsis: () => [],
  Literal: () => [],
  Attribute: (e) => [e.value],
  Call: (e) => [e.func, ...e.args, ...e.keywords],
  BoolOp: (e) => [...e.values],
  IfExp: (e) => [e.test, e.body, e.orelse],
  Comp: compChildren,
  Lambda: (e) => [...e.args.exprs, e.body],
  Sequence: (e) => [...e.elts],
  CompoundExpr: (e) => [...e.children],
};

export function exprChildren(expr: PyExpr): PyExpr[] {
  const getter = EXPR_CHILD_GETTERS[expr.kind] as (e: PyExpr) => PyExpr[];
  return getter(expr);
}

const STMT_CHILD_GETTERS: {
  readonly [K in PyStmt["kind"]]: (s: Extract<PyStmt, { kind: K }>) => PyNode[];
} = {
  FunctionDef: (s) => [
    ...s.decorators,
    ...s.args.exprs,
    ...(s.returns ? [s.returns] : []),
    ...s.body,
  ],
  ClassDef: (s) => [...s.decorators, ...s.bases, ...s.keywords, ...s.body],
  If: (s) => [s.test, ...s.body, ...s.orelse],
  Loop: (s) => [s.header, ...s.body, ...s.orelse],
  Try: (s) => [...s.body, ...s.handlers, ...s.orelse, ...s.finalbody],
  Match: (s) => {
    const out: PyNode[] = [s.subject];
    for (const c of s.cases) {
      if (c.guard) out.push(c.guard);
      out.push(...c.body);
    }
    return out;
  },
  With: (s) => [...s.items, ...s.body],
  Return: (s) => (s.value ? [s.value] : []),
  Assert: (s) => (s.msg ? [s.test, s.msg] : [s.test]),
  Pass: () => [],
  Import: () => [],
  ImportFrom: () => [],
  Assign: (s) => [...s.targets, s.value],
  AnnAssign: (s) =>
    s.value ? [s.target, s.annotation, s.value] : [s.target, s.annotation],
  ExprStmt: (s) => [s.value],
  SimpleStmt: (s) => [...s.exprs],
};

function stmtChildren(stmt: PyStmt): PyNode[] {
  const getter = STMT_CHILD_GETTERS[stmt.kind] as (s: PyStmt) => PyNode[];
  return getter(stmt);
}

export function walkPyTree(node: PyNode, visit: (item: PyNode) => void): void {
  const stack: PyNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    visit(current);
    let children: PyNode[];
    if (current.kind === "Module") {
      children = [...current.body];
    } else if (current.kind === "ExceptHandler") {
      children = current.type
        ? [current.type, ...current.body]
        : [...current.body];
    } else if (isExprNode(current)) {
      children = exprChildren(current);
    } else {
      children = stmtChildren(current);
    }
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i];
      if (child) stack.push(child);
    }
  }
}
