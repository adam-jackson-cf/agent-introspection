/**
 * Python cyclomatic, cognitive, nesting, and escape-hatch AST walker.
 *
 * Exact TypeScript port of `_PyMetricsWalker` and predicates (lines 447-606)
 * in `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import type {
  PyExceptHandler,
  PyExpr,
  PyNode,
  PyStmt,
} from "./ast-metrics-python-ast";
import {
  exprChildren,
  isExprNode,
  walkPyTree,
} from "./ast-metrics-python-tree";

export type PyFuncStmt = Extract<PyStmt, { kind: "FunctionDef" }>;
export type PyClassStmt = Extract<PyStmt, { kind: "ClassDef" }>;

export function isSwallowedPyHandler(handler: PyExceptHandler): boolean {
  if (handler.body.length === 0) return true;
  for (const stmt of handler.body) {
    if (stmt.kind === "Pass") continue;
    if (stmt.kind === "ExprStmt" && stmt.value.kind === "Ellipsis") continue;
    return false;
  }
  return true;
}

export function isPyCastCall(node: Extract<PyExpr, { kind: "Call" }>): boolean {
  const fn = node.func;
  return (
    (fn.kind === "Name" && fn.id === "cast") ||
    (fn.kind === "Attribute" && fn.attr === "cast")
  );
}

export function isPyAnyNode(node: PyNode): boolean {
  return (
    (node.kind === "Name" && node.id === "Any") ||
    (node.kind === "Attribute" && node.attr === "Any")
  );
}

export function countSubtreeEscapesAndSwallowed(
  node: PyNode,
): readonly [number, number] {
  let escapes = 0;
  let swallowed = 0;
  walkPyTree(node, (sub) => {
    if (
      isPyAnyNode(sub) ||
      (isExprNode(sub) && sub.kind === "Call" && isPyCastCall(sub))
    ) {
      escapes += 1;
    } else if (sub.kind === "ExceptHandler" && isSwallowedPyHandler(sub)) {
      swallowed += 1;
    }
  });
  return [escapes, swallowed];
}

type SimplePyStmt = Exclude<
  PyStmt,
  {
    kind: "FunctionDef" | "ClassDef" | "If" | "Loop" | "Try" | "Match" | "With";
  }
>;

const SIMPLE_EXPR_GETTERS: {
  readonly [K in SimplePyStmt["kind"]]: (
    s: Extract<SimplePyStmt, { kind: K }>,
  ) => PyExpr[];
} = {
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

function simpleStmtExprs(stmt: SimplePyStmt): PyExpr[] {
  const getter = SIMPLE_EXPR_GETTERS[stmt.kind] as (
    s: SimplePyStmt,
  ) => PyExpr[];
  return getter(stmt);
}

export class PyMetricsWalker {
  private readonly root: PyFuncStmt;
  cyclomatic = 1;
  cognitive = 0;
  maxNesting = 0;
  branches = 0;
  returns = 0;
  typeEscapes = 0;
  swallowedCatches = 0;

  constructor(root: PyFuncStmt) {
    this.root = root;
  }

  walkRoot(): void {
    for (const dec of this.root.decorators) this.walkExpr(dec, 0);
    for (const expr of this.root.args.exprs) this.walkExpr(expr, 0);
    if (this.root.returns) this.walkExpr(this.root.returns, 0);
    this.walkStmts(this.root.body, 0);
  }

  private bumpNesting(depth: number): void {
    if (depth > this.maxNesting) this.maxNesting = depth;
  }

  private walkStmts(stmts: readonly PyStmt[], nesting: number): void {
    for (const stmt of stmts) this.walkStmt(stmt, nesting);
  }

  private walkStmt(stmt: PyStmt, nesting: number): void {
    if (stmt.kind === "FunctionDef") {
      this.cognitive += 1;
      return;
    }
    if (stmt.kind === "ClassDef") return;
    if (stmt.kind === "If") {
      this.visitIf(stmt, nesting, false);
    } else if (stmt.kind === "Loop") {
      this.visitLoop(stmt, nesting);
    } else if (stmt.kind === "Try") {
      this.visitTry(stmt, nesting);
    } else if (stmt.kind === "Match") {
      this.visitMatch(stmt, nesting);
    } else if (stmt.kind === "With") {
      this.bumpNesting(nesting + 1);
      for (const item of stmt.items) this.walkExpr(item, nesting);
      this.walkStmts(stmt.body, nesting + 1);
    } else {
      this.visitSimpleStmt(stmt, nesting);
    }
  }

  private visitSimpleStmt(
    stmt: Exclude<
      PyStmt,
      {
        kind:
          "FunctionDef" | "ClassDef" | "If" | "Loop" | "Try" | "Match" | "With";
      }
    >,
    nesting: number,
  ): void {
    if (stmt.kind === "Return") this.returns += 1;
    const exprs = simpleStmtExprs(stmt);
    for (const e of exprs) this.walkExpr(e, nesting);
  }

  private scoreComp(
    expr: Extract<PyExpr, { kind: "Comp" }>,
    nesting: number,
  ): void {
    for (const gen of expr.generators) {
      if (gen.ifs.length > 0) {
        this.cyclomatic += gen.ifs.length;
        this.branches += gen.ifs.length;
        this.cognitive += gen.ifs.length * (1 + nesting);
      }
    }
  }

  private walkExpr(expr: PyExpr, nesting: number): void {
    if (expr.kind === "IfExp") {
      this.visitIfExp(expr, nesting);
      return;
    }
    if (expr.kind === "BoolOp") {
      this.cyclomatic += expr.values.length - 1;
      this.cognitive += 1;
    } else if (expr.kind === "Comp") {
      this.scoreComp(expr, nesting);
    } else if (
      (expr.kind === "Call" && isPyCastCall(expr)) ||
      isPyAnyNode(expr)
    ) {
      this.typeEscapes += 1;
    }
    const childNesting = expr.kind === "Lambda" ? nesting + 1 : nesting;
    for (const child of exprChildren(expr)) this.walkExpr(child, childNesting);
  }

  private visitIfExp(
    expr: Extract<PyExpr, { kind: "IfExp" }>,
    nesting: number,
  ): void {
    this.cyclomatic += 1;
    this.branches += 1;
    this.cognitive += 1 + nesting;
    this.bumpNesting(nesting + 1);
    this.walkExpr(expr.test, nesting);
    this.walkExpr(expr.body, nesting + 1);
    this.walkExpr(expr.orelse, nesting + 1);
  }

  private visitIf(
    stmt: Extract<PyStmt, { kind: "If" }>,
    nesting: number,
    isElif: boolean,
  ): void {
    this.cyclomatic += 1;
    this.branches += 1;
    this.cognitive += isElif ? 1 : 1 + nesting;
    this.bumpNesting(nesting + 1);
    this.walkExpr(stmt.test, nesting);
    this.walkStmts(stmt.body, nesting + 1);
    const onlyElse = stmt.orelse.length === 1 ? stmt.orelse[0] : undefined;
    if (onlyElse && onlyElse.kind === "If") {
      this.visitIf(onlyElse, nesting, true);
    } else if (stmt.orelse.length > 0) {
      this.cognitive += 1;
      this.walkStmts(stmt.orelse, nesting + 1);
    }
  }

  private visitLoop(
    stmt: Extract<PyStmt, { kind: "Loop" }>,
    nesting: number,
  ): void {
    this.cyclomatic += 1;
    this.branches += 1;
    this.cognitive += 1 + nesting;
    this.bumpNesting(nesting + 1);
    this.walkExpr(stmt.header, nesting);
    this.walkStmts(stmt.body, nesting + 1);
    if (stmt.orelse.length > 0) {
      this.cognitive += 1;
      this.walkStmts(stmt.orelse, nesting + 1);
    }
  }

  private visitTry(
    stmt: Extract<PyStmt, { kind: "Try" }>,
    nesting: number,
  ): void {
    this.bumpNesting(nesting + 1);
    this.walkStmts(stmt.body, nesting + 1);
    for (const handler of stmt.handlers) {
      this.cyclomatic += 1;
      this.branches += 1;
      this.cognitive += 1 + nesting;
      if (isSwallowedPyHandler(handler)) this.swallowedCatches += 1;
      this.walkStmts(handler.body, nesting + 1);
    }
    this.walkStmts(stmt.orelse, nesting + 1);
    this.walkStmts(stmt.finalbody, nesting + 1);
  }

  private visitMatch(
    stmt: Extract<PyStmt, { kind: "Match" }>,
    nesting: number,
  ): void {
    this.cognitive += 1 + nesting;
    this.bumpNesting(nesting + 1);
    this.walkExpr(stmt.subject, nesting);
    for (const c of stmt.cases) {
      if (!c.isWildcard) {
        this.cyclomatic += 1;
        this.branches += 1;
      }
      if (c.guard !== null) this.walkExpr(c.guard, nesting + 1);
      this.walkStmts(c.body, nesting + 1);
    }
  }
}
