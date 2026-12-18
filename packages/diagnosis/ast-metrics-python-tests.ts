/**
 * Python test-quality analyzer and shared Python AST helpers.
 *
 * Exact TypeScript port of lines 608-623 and 746-922 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import type {
  PyArguments,
  PyExpr,
  PyModule,
  PyNode,
  PyStmt,
} from "./ast-metrics-python-ast";
import {
  PY_ASSERT_CALLS,
  PY_MOCK_NAMES,
  PY_MOCKER_ATTRS,
  PY_MONKEYPATCH_ATTRS,
  PY_SKIP_NAMES,
  PY_SLEEP_OWNERS,
} from "./ast-metrics-python-test-rules";
import { walkPyTree } from "./ast-metrics-python-tree";
import { mockRatio, type TestQualityMetrics } from "./ast-metrics-types";

type PyFuncStmt = Extract<PyStmt, { kind: "FunctionDef" }>;
type PyClassStmt = Extract<PyStmt, { kind: "ClassDef" }>;

export function pyParamCount(args: PyArguments, isMethod: boolean): number {
  let total =
    args.posonlyargs.length + args.args.length + args.kwonlyargs.length;
  if (args.vararg !== null) total += 1;
  if (args.kwarg !== null) total += 1;
  const firstArgs = args.posonlyargs.length > 0 ? args.posonlyargs : args.args;
  const first = firstArgs[0];
  if (isMethod && (first === "self" || first === "cls")) {
    total = Math.max(0, total - 1);
  }
  return total;
}

export function pyCallName(expr: PyExpr): readonly [string | null, string] {
  if (expr.kind === "Name") return [null, expr.id];
  if (expr.kind === "Attribute") {
    const owner = expr.value.kind === "Name" ? expr.value.id : null;
    return [owner, expr.attr];
  }
  return [null, ""];
}

function isMockCall(expr: Extract<PyExpr, { kind: "Call" }>): boolean {
  const [owner, name] = pyCallName(expr.func);
  if (PY_MOCK_NAMES.has(name)) return true;
  if (owner === "monkeypatch" && PY_MONKEYPATCH_ATTRS.has(name)) return true;
  return owner === "mocker" && PY_MOCKER_ATTRS.has(name);
}

function isSkipNode(expr: PyExpr): boolean {
  const target = expr.kind === "Call" ? expr.func : expr;
  const [, name] = pyCallName(target);
  return PY_SKIP_NAMES.has(name);
}

function isSleepCall(expr: Extract<PyExpr, { kind: "Call" }>): boolean {
  const [owner, name] = pyCallName(expr.func);
  return name === "sleep" && PY_SLEEP_OWNERS.has(owner);
}

function testFuncStats(fn: PyFuncStmt): readonly [number, number, number] {
  let assertions = 0;
  let controlFlow = 0;
  walkPyTree(fn, (node) => {
    if (node.kind === "Assert") {
      assertions += 1;
    } else if (node.kind === "Call") {
      const [, name] = pyCallName(node.func);
      if (PY_ASSERT_CALLS.has(name)) assertions += 1;
    } else if (
      node.kind === "If" ||
      node.kind === "Loop" ||
      node.kind === "Try"
    ) {
      controlFlow += 1;
    }
  });
  const firstArg = fn.args.args[0];
  const isMethod = firstArg === "self" || firstArg === "cls";
  let fixtureParams = pyParamCount(fn.args, isMethod);
  for (const dec of fn.decorators) {
    if (dec.kind === "Call" && pyCallName(dec.func)[1] === "usefixtures") {
      fixtureParams += dec.args.length;
    }
  }
  return [assertions, controlFlow, fixtureParams];
}

function testCaseAliases(tree: PyModule): Set<string> {
  const aliases = new Set<string>();
  walkPyTree(tree, (node) => {
    if (node.kind !== "ImportFrom") return;
    for (const alias of node.names) {
      if (alias.name.endsWith("TestCase")) {
        aliases.add(alias.asname ?? alias.name);
      }
    }
  });
  return aliases;
}

function isTestCaseClass(
  cls: PyClassStmt,
  aliases: ReadonlySet<string>,
): boolean {
  for (const base of cls.bases) {
    const [, name] = pyCallName(base);
    if (name.endsWith("TestCase") || aliases.has(name)) return true;
  }
  return false;
}

function collectClassTestMethods(
  cls: PyClassStmt,
  aliases: ReadonlySet<string>,
): PyFuncStmt[] {
  const prefix = isTestCaseClass(cls, aliases)
    ? "test"
    : cls.name.startsWith("Test")
      ? "test_"
      : null;
  if (prefix === null) return [];
  const methods: PyFuncStmt[] = [];
  for (const child of cls.body) {
    if (child.kind === "FunctionDef" && child.name.startsWith(prefix)) {
      methods.push(child);
    }
  }
  return methods;
}

function collectTestFuncs(tree: PyModule): PyFuncStmt[] {
  const tests: PyFuncStmt[] = [];
  const aliases = testCaseAliases(tree);
  for (const stmt of tree.body) {
    if (stmt.kind === "FunctionDef" && stmt.name.startsWith("test_")) {
      tests.push(stmt);
    } else if (stmt.kind === "ClassDef") {
      tests.push(...collectClassTestMethods(stmt, aliases));
    }
  }
  return tests;
}

function bareSkipMarkers(markers: readonly PyExpr[]): number {
  let count = 0;
  for (const m of markers) {
    if (m.kind !== "Call" && isSkipNode(m)) count += 1;
  }
  return count;
}

function pytestmarkMarkers(
  stmt: Extract<PyStmt, { kind: "Assign" | "AnnAssign" }>,
): readonly PyExpr[] {
  const targets = stmt.kind === "Assign" ? stmt.targets : [stmt.target];
  const hasTarget = targets.some(
    (t) => t.kind === "Name" && t.id === "pytestmark",
  );
  if (!hasTarget || stmt.value === null) return [];
  if (
    stmt.value.kind === "Sequence" &&
    (stmt.value.seqKind === "list" || stmt.value.seqKind === "tuple")
  ) {
    return stmt.value.elts;
  }
  return [stmt.value];
}

function funcDecoratorMarkers(fn: PyFuncStmt): readonly [number, number] {
  const skipHits = bareSkipMarkers(fn.decorators);
  let fixtureDepth = 0;
  for (const dec of fn.decorators) {
    const [, decName] = pyCallName(dec.kind === "Call" ? dec.func : dec);
    if (decName === "fixture") {
      fixtureDepth = Math.max(fixtureDepth, pyParamCount(fn.args, false));
    }
  }
  return [skipHits, fixtureDepth];
}

interface MarkerCounts {
  mockCount: number;
  privateImports: number;
  skipXfail: number;
  sleepMarkers: number;
  fixtureMax: number;
}

function countPrivateAliases(
  node: Extract<PyNode, { kind: "ImportFrom" }>,
): number {
  let count = 0;
  for (const alias of node.names) {
    if (alias.name.startsWith("_") && !alias.name.startsWith("__")) count += 1;
  }
  return count;
}

function accumulateCallMarkers(
  node: Extract<PyNode, { kind: "Call" }>,
  counts: MarkerCounts,
): void {
  if (isMockCall(node)) counts.mockCount += 1;
  if (isSleepCall(node)) counts.sleepMarkers += 1;
  if (isSkipNode(node)) counts.skipXfail += 1;
}

function accumulateMarkerNode(node: PyNode, counts: MarkerCounts): void {
  if (node.kind === "ImportFrom") {
    counts.privateImports += countPrivateAliases(node);
  } else if (node.kind === "Call") {
    accumulateCallMarkers(node, counts);
  } else if (node.kind === "FunctionDef") {
    const [decSkips, decFix] = funcDecoratorMarkers(node);
    counts.skipXfail += decSkips;
    counts.fixtureMax = Math.max(counts.fixtureMax, decFix);
  } else if (node.kind === "ClassDef") {
    counts.skipXfail += bareSkipMarkers(node.decorators);
  } else if (node.kind === "Assign" || node.kind === "AnnAssign") {
    counts.skipXfail += bareSkipMarkers(pytestmarkMarkers(node));
  }
}

function fileTestMarkers(
  tree: PyModule,
): readonly [number, number, number, number, number] {
  const counts: MarkerCounts = {
    mockCount: 0,
    privateImports: 0,
    skipXfail: 0,
    sleepMarkers: 0,
    fixtureMax: 0,
  };
  walkPyTree(tree, (node) => accumulateMarkerNode(node, counts));
  return [
    counts.mockCount,
    counts.privateImports,
    counts.skipXfail,
    counts.sleepMarkers,
    counts.fixtureMax,
  ];
}

export function analyzePythonTests(tree: PyModule): TestQualityMetrics {
  const testFuncs = collectTestFuncs(tree);
  let assertionCount = 0;
  let zeroAssertion = 0;
  let controlFlow = 0;
  let fixtureDepth = 0;
  for (const fn of testFuncs) {
    const [asserts, cf, fixDepth] = testFuncStats(fn);
    assertionCount += asserts;
    if (asserts === 0) zeroAssertion += 1;
    controlFlow += cf;
    if (fixDepth > fixtureDepth) fixtureDepth = fixDepth;
  }
  const [mockCount, privateImports, skipXfail, sleepMarkers, fixMax] =
    fileTestMarkers(tree);
  if (fixMax > fixtureDepth) fixtureDepth = fixMax;
  return {
    test_count: testFuncs.length,
    assertion_count: assertionCount,
    zero_assertion_tests: zeroAssertion,
    in_test_control_flow: controlFlow,
    fixture_depth: fixtureDepth,
    mock_count: mockCount,
    mock_to_assertion_ratio: mockRatio(mockCount, assertionCount),
    private_symbol_imports: privateImports,
    skip_xfail_count: skipXfail,
    sleep_wait_markers: sleepMarkers,
  };
}
