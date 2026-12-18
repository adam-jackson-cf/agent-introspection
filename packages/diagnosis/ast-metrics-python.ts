/**
 * Python file snapshot, function/class metrics, and import/export analyzer.
 *
 * Exact TypeScript port of lines 620-745 and 924-975 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import { PySyntaxError, type PyModule } from "./ast-metrics-python-ast";
import { parsePythonModule } from "./ast-metrics-python-parse";
import { analyzePythonTests, pyParamCount } from "./ast-metrics-python-tests";
import { walkPyTree } from "./ast-metrics-python-tree";
import {
  PyMetricsWalker,
  countSubtreeEscapesAndSwallowed,
  type PyClassStmt,
  type PyFuncStmt,
} from "./ast-metrics-python-walk";
import {
  countSlocPrefix,
  sourceFingerprint,
  splitLines,
  type FileSnapshot,
  type SymbolMetrics,
} from "./ast-metrics-types";

const PY_TYPE_ESCAPE_COMMENT = /#\s*(?:type:\s*ignore\b|noqa\b)/i;

function pyCommentTypeEscapes(
  lines: readonly string[],
  start: number,
  end: number,
): number {
  let count = 0;
  const from = Math.max(0, start - 1);
  const to = Math.min(lines.length, end);
  for (let i = from; i < to; i += 1) {
    if (PY_TYPE_ESCAPE_COMMENT.test(lines[i] ?? "")) count += 1;
  }
  return count;
}

function pyDecoratedFingerprint(
  node: PyFuncStmt | PyClassStmt,
  lines: readonly string[],
  end: number,
): string {
  let first = node.lineno;
  for (const decLine of node.decoratorLines) {
    if (decLine < first) first = decLine;
  }
  return sourceFingerprint(lines.slice(first - 1, end));
}

function pyFunctionMetrics(
  node: PyFuncStmt,
  lines: readonly string[],
  qualifiedName: string,
  isMethod: boolean,
): SymbolMetrics {
  const start = node.lineno;
  const end = node.endLine;
  const walker = new PyMetricsWalker(node);
  walker.walkRoot();
  const commentEscapes = pyCommentTypeEscapes(lines, start, end);
  return {
    qualified_name: qualifiedName,
    kind: isMethod ? "method" : "function",
    start_line: start,
    end_line: end,
    sloc: countSlocPrefix(lines.slice(start - 1, end), "#"),
    cyclomatic_complexity: walker.cyclomatic,
    cognitive_complexity: walker.cognitive,
    max_nesting_depth: walker.maxNesting,
    param_count: pyParamCount(node.args, isMethod),
    branch_count: walker.branches,
    return_count: walker.returns,
    type_escapes: walker.typeEscapes + commentEscapes,
    swallowed_catches: walker.swallowedCatches,
    is_exported: !node.name.startsWith("_"),
    method_count: 0,
    body_hash: pyDecoratedFingerprint(node, lines, end),
  };
}

function pyClassMetrics(
  node: PyClassStmt,
  lines: readonly string[],
  qualifiedName: string,
): readonly [SymbolMetrics, SymbolMetrics[]] {
  const start = node.lineno;
  const end = node.endLine;
  const methods: SymbolMetrics[] = [];
  for (const child of node.body) {
    if (child.kind === "FunctionDef") {
      methods.push(
        pyFunctionMetrics(child, lines, `${qualifiedName}.${child.name}`, true),
      );
    }
  }
  const commentEscapes = pyCommentTypeEscapes(lines, start, end);
  const [astEscapes, swallowed] = countSubtreeEscapesAndSwallowed(node);
  let cycSum = 0;
  let cogSum = 0;
  let maxNest = 0;
  let branchSum = 0;
  let returnSum = 0;
  for (const m of methods) {
    cycSum += m.cyclomatic_complexity - 1;
    cogSum += m.cognitive_complexity;
    if (m.max_nesting_depth > maxNest) maxNest = m.max_nesting_depth;
    branchSum += m.branch_count;
    returnSum += m.return_count;
  }
  const clsSym: SymbolMetrics = {
    qualified_name: qualifiedName,
    kind: "class",
    start_line: start,
    end_line: end,
    sloc: countSlocPrefix(lines.slice(start - 1, end), "#"),
    cyclomatic_complexity: Math.max(1, cycSum + 1),
    cognitive_complexity: cogSum,
    max_nesting_depth: maxNest,
    param_count: 0,
    branch_count: branchSum,
    return_count: returnSum,
    type_escapes: astEscapes + commentEscapes,
    swallowed_catches: swallowed,
    is_exported: !node.name.startsWith("_"),
    method_count: methods.length,
    body_hash: pyDecoratedFingerprint(node, lines, end),
  };
  return [clsSym, methods];
}

function pyExplicitAllCount(tree: PyModule): number | null {
  for (const stmt of tree.body) {
    if (stmt.kind !== "Assign") continue;
    const hasAll = stmt.targets.some(
      (t) => t.kind === "Name" && t.id === "__all__",
    );
    if (hasAll && stmt.value.kind === "Sequence") {
      return stmt.value.elts.length;
    }
  }
  return null;
}

function pyImportAndExportCounts(tree: PyModule): readonly [number, number] {
  const imports = new Set<string>();
  walkPyTree(tree, (node) => {
    if (node.kind === "Import") {
      for (const alias of node.names) imports.add(alias.name);
    } else if (node.kind === "ImportFrom") {
      imports.add(`${".".repeat(node.level)}${node.module ?? ""}`);
    }
  });
  const explicitAll = pyExplicitAllCount(tree);
  if (explicitAll !== null) return [imports.size, explicitAll];
  let publicDefs = 0;
  for (const stmt of tree.body) {
    if (
      (stmt.kind === "FunctionDef" || stmt.kind === "ClassDef") &&
      !stmt.name.startsWith("_")
    ) {
      publicDefs += 1;
    }
  }
  return [imports.size, publicDefs];
}

export function analyzePython(
  filePath: string,
  source: string,
  isTest: boolean,
): FileSnapshot {
  const lines = splitLines(source);
  let tree: PyModule;
  try {
    tree = parsePythonModule(source);
  } catch (err) {
    if (!(err instanceof PySyntaxError)) throw err;
    return {
      file_path: filePath,
      language: "python",
      is_test_file: isTest,
      sloc: countSlocPrefix(lines, "#"),
      total_lines: lines.length,
      import_fanout: 0,
      export_count: 0,
      type_escapes: pyCommentTypeEscapes(lines, 1, lines.length),
      swallowed_catches: 0,
      symbols: [],
      test_quality: null,
      parse_error: true,
    };
  }
  const symbols: SymbolMetrics[] = [];
  for (const stmt of tree.body) {
    if (stmt.kind === "FunctionDef") {
      symbols.push(pyFunctionMetrics(stmt, lines, stmt.name, false));
    } else if (stmt.kind === "ClassDef") {
      const [clsSym, methods] = pyClassMetrics(stmt, lines, stmt.name);
      symbols.push(clsSym, ...methods);
    }
  }
  const [importFanout, exportCount] = pyImportAndExportCounts(tree);
  const [astEscapes, swallowed] = countSubtreeEscapesAndSwallowed(tree);
  const commentEscapes = pyCommentTypeEscapes(lines, 1, lines.length);
  return {
    file_path: filePath,
    language: "python",
    is_test_file: isTest,
    sloc: countSlocPrefix(lines, "#"),
    total_lines: lines.length,
    import_fanout: importFanout,
    export_count: exportCount,
    type_escapes: astEscapes + commentEscapes,
    swallowed_catches: swallowed,
    symbols,
    test_quality: isTest ? analyzePythonTests(tree) : null,
    parse_error: false,
  };
}
