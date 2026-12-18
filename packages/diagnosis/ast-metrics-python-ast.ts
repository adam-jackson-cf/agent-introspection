/**
 * Compact Python 3.12 AST types for structural metrics.
 *
 * Mirrors the exact subset of CPython `ast` nodes inspected by
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

export class PySyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PySyntaxError";
  }
}

export type PyTokenKind =
  "NAME" | "NUMBER" | "STRING" | "OP" | "NEWLINE" | "INDENT" | "DEDENT" | "EOF";

export interface PyToken {
  readonly kind: PyTokenKind;
  readonly value: string;
  readonly line: number;
  readonly endLine: number;
  readonly fExprs?: readonly string[];
}

export interface PyAlias {
  readonly name: string;
  readonly asname: string | null;
}

export interface PyArguments {
  readonly posonlyargs: readonly string[];
  readonly args: readonly string[];
  readonly kwonlyargs: readonly string[];
  readonly vararg: string | null;
  readonly kwarg: string | null;
  readonly exprs: readonly PyExpr[];
}

export interface PyComprehension {
  readonly iter: PyExpr;
  readonly ifs: readonly PyExpr[];
}

export interface PyExceptHandler {
  readonly kind: "ExceptHandler";
  readonly type: PyExpr | null;
  readonly body: readonly PyStmt[];
  readonly lineno: number;
  readonly endLine: number;
}

export interface PyMatchCase {
  readonly isWildcard: boolean;
  readonly guard: PyExpr | null;
  readonly body: readonly PyStmt[];
}

export type PyExpr =
  | {
      readonly kind: "Name";
      readonly id: string;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Attribute";
      readonly value: PyExpr;
      readonly attr: string;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Call";
      readonly func: PyExpr;
      readonly args: readonly PyExpr[];
      readonly keywords: readonly PyExpr[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "BoolOp";
      readonly op: "and" | "or";
      readonly values: readonly PyExpr[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "IfExp";
      readonly test: PyExpr;
      readonly body: PyExpr;
      readonly orelse: PyExpr;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Comp";
      readonly elts: readonly PyExpr[];
      readonly generators: readonly PyComprehension[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Lambda";
      readonly args: PyArguments;
      readonly body: PyExpr;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Sequence";
      readonly seqKind: "list" | "tuple" | "set";
      readonly elts: readonly PyExpr[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Ellipsis";
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Literal";
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "CompoundExpr";
      readonly children: readonly PyExpr[];
      readonly lineno: number;
      readonly endLine: number;
    };

export type PyStmt =
  | {
      readonly kind: "FunctionDef";
      readonly isAsync: boolean;
      readonly name: string;
      readonly args: PyArguments;
      readonly body: readonly PyStmt[];
      readonly decorators: readonly PyExpr[];
      readonly decoratorLines: readonly number[];
      readonly returns: PyExpr | null;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "ClassDef";
      readonly name: string;
      readonly bases: readonly PyExpr[];
      readonly keywords: readonly PyExpr[];
      readonly body: readonly PyStmt[];
      readonly decorators: readonly PyExpr[];
      readonly decoratorLines: readonly number[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "If";
      readonly test: PyExpr;
      readonly body: readonly PyStmt[];
      readonly orelse: readonly PyStmt[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Loop";
      readonly isWhile: boolean;
      readonly header: PyExpr;
      readonly body: readonly PyStmt[];
      readonly orelse: readonly PyStmt[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Try";
      readonly body: readonly PyStmt[];
      readonly handlers: readonly PyExceptHandler[];
      readonly orelse: readonly PyStmt[];
      readonly finalbody: readonly PyStmt[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Match";
      readonly subject: PyExpr;
      readonly cases: readonly PyMatchCase[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "With";
      readonly items: readonly PyExpr[];
      readonly body: readonly PyStmt[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Return";
      readonly value: PyExpr | null;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Assert";
      readonly test: PyExpr;
      readonly msg: PyExpr | null;
      readonly lineno: number;
      readonly endLine: number;
    }
  | { readonly kind: "Pass"; readonly lineno: number; readonly endLine: number }
  | {
      readonly kind: "Import";
      readonly names: readonly PyAlias[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "ImportFrom";
      readonly level: number;
      readonly module: string | null;
      readonly names: readonly PyAlias[];
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "Assign";
      readonly targets: readonly PyExpr[];
      readonly value: PyExpr;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "AnnAssign";
      readonly target: PyExpr;
      readonly annotation: PyExpr;
      readonly value: PyExpr | null;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "ExprStmt";
      readonly value: PyExpr;
      readonly lineno: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "SimpleStmt";
      readonly exprs: readonly PyExpr[];
      readonly lineno: number;
      readonly endLine: number;
    };

export interface PyModule {
  readonly kind: "Module";
  readonly body: readonly PyStmt[];
}

export type PyNode = PyModule | PyStmt | PyExceptHandler | PyExpr;
