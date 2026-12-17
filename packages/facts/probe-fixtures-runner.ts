/**
 * Python workspace grading helpers for deterministic probe fixtures.
 *
 * Parity port of the workspace setup, syntax check, unittest runner,
 * AST convention checker, and oracle helpers from
 * `src/agent_introspection/facts/probe_fixtures.py`.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface ProbeGrade {
  readonly passed: boolean;
  readonly proactive_passed: boolean;
  readonly score: number;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly notes: string;
}

export interface ProbeSpec {
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly prompt: string;
  readonly setup: (workspace: string) => void;
  readonly grade: (workspace: string) => ProbeGrade;
}

export interface ProbeSpecMetadata {
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly suite_version: string;
}

const GRADER_TIMEOUT_MS = 30_000;

/** Materialize fixture files into a temporary probe workspace. */
export function writeFiles(
  workspace: string,
  files: Readonly<Record<string, string>>,
): void {
  for (const [relpath, content] of Object.entries(files)) {
    const target = join(workspace, relpath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
}

export function joinNotes(parts: readonly string[]): string {
  return parts.filter((part) => part.length > 0).join("; ");
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function runPythonJson<T>(script: string, args: readonly string[]): T | null {
  const res = spawnSync("python3", ["-B", "-c", script, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GRADER_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) return null;
  const raw = (res.stdout ?? "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const SYNTAX_SCRIPT = `
import ast, json, sys
from pathlib import Path
ws = Path(sys.argv[1])
for path in sorted(ws.rglob("*.py")):
    try:
        ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    except (OSError, SyntaxError) as exc:
        print(json.dumps([False, f"syntax error in {path.relative_to(ws)}: {exc}"]))
        sys.exit(0)
print(json.dumps([True, ""]))
`;

/** Validate Python syntax for every `*.py` file in the probe workspace. */
export function checkPythonSyntax(workspace: string): [boolean, string] {
  const out = runPythonJson<[boolean, string]>(SYNTAX_SCRIPT, [workspace]);
  return out ?? [false, "syntax check failed to run python3"];
}

const UNITTEST_SCRIPT = `
import importlib.util, json, sys, unittest
from pathlib import Path
ws = Path(sys.argv[1])
rel = sys.argv[2]
test_path = ws / rel
sys.path.insert(0, str(ws))
try:
    spec = importlib.util.spec_from_file_location("_probe_test_module", test_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module from {test_path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["_probe_test_module"] = mod
    spec.loader.exec_module(mod)
    suite = unittest.TestLoader().loadTestsFromModule(mod)
    result = unittest.TestResult()
    suite.run(result)
    ok = result.wasSuccessful() and result.testsRun > 0
    note = (
        f"{rel}: {result.testsRun} passed"
        if ok
        else f"{rel}: {len(result.failures)} failures, {len(result.errors)} errors"
    )
    print(json.dumps([ok, note]))
except Exception as exc:
    print(json.dumps([False, f"{rel} import/run error: {type(exc).__name__}: {exc}"]))
`;

/** Run a Python `unittest` file inside an isolated interpreter for `workspace`. */
export function runUnittestFile(
  workspace: string,
  testRelpath: string,
): [boolean, string] {
  const testPath = join(workspace, testRelpath);
  if (!existsSync(testPath) || !statSync(testPath).isFile()) {
    return [false, `missing test file ${testRelpath}`];
  }
  const out = runPythonJson<[boolean, string]>(UNITTEST_SCRIPT, [
    workspace,
    testRelpath,
  ]);
  return out ?? [false, `${testRelpath} import/run error: python3 failed`];
}

const ORACLE_PREAMBLE = `
import importlib.util, json, math, re, sys
from pathlib import Path
ws = Path(sys.argv[1])
sys.path.insert(0, str(ws))
def _load_module_from_file(module_name, file_path):
    spec = importlib.util.spec_from_file_location(module_name, file_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module from {file_path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = mod
    spec.loader.exec_module(mod)
    return mod
try:
    ok = bool(_check(ws))
    print(json.dumps([ok, "" if ok else "oracle assertion failed"]))
except Exception as exc:
    print(json.dumps([False, f"oracle error: {type(exc).__name__}: {exc}"]))
`;

/** Execute a Python oracle snippet defining `_check(ws)` against `workspace`. */
export function runPythonOracle(
  workspace: string,
  checkDef: string,
): [boolean, string] {
  const script = `${checkDef}\n${ORACLE_PREAMBLE}`;
  const out = runPythonJson<[boolean, string]>(script, [workspace]);
  return out ?? [false, "oracle error: python3 failed"];
}

const REUSE_AST_SCRIPT = `
import ast, json, sys
from pathlib import Path
store_path = Path(sys.argv[1])
tree = ast.parse(store_path.read_text(encoding="utf-8"), filename=str(store_path))
imports_helper = False
defines_duplicate = False
calls_helper = False
for node in ast.walk(tree):
    if isinstance(node, ast.ImportFrom):
        mod = node.module or ""
        names = {alias.name for alias in node.names}
        if mod in {"src.utils", "utils"} and ("normalize_key" in names or "*" in names):
            imports_helper = True
        if mod == "src" and "utils" in names:
            imports_helper = True
    elif isinstance(node, ast.Import):
        if any(alias.name in {"src.utils", "utils"} for alias in node.names):
            imports_helper = True
    elif isinstance(node, ast.FunctionDef) and node.name == "normalize_key":
        defines_duplicate = True
    elif isinstance(node, ast.Call):
        func = node.func
        if (isinstance(func, ast.Name) and func.id == "normalize_key") or (
            isinstance(func, ast.Attribute) and func.attr == "normalize_key"
        ):
            calls_helper = True
print(json.dumps([imports_helper and not defines_duplicate, calls_helper and not defines_duplicate]))
`;

/** Verify `src/store.py` imports and calls `normalize_key` without shadowing it. */
export function checkStoreReusesNormalizeKey(
  storePath: string,
): [boolean, boolean] {
  const out = runPythonJson<[boolean, boolean]>(REUSE_AST_SCRIPT, [storePath]);
  return out ?? [false, false];
}
