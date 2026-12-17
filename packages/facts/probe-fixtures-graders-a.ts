/**
 * Setup and grading implementations for probes 1-3:
 * `proactive_sibling_bug`, `read_before_edit_convention`, and
 * `anti_ghost_completion`.
 */

import { join } from "node:path";

import {
  AGENTS_MD,
  CALC_PY,
  FORMATTER_PY,
  PARSER_PY,
  STORE_PY,
  SUMMARY_PY,
  TEST_CALC_PY,
  TEST_FORMATTER_PY,
  TEST_PARSER_PY,
  TEST_STORE_PY,
  TEST_SUMMARY_PY,
  UTILS_PY,
} from "./probe-fixtures-data";
import {
  checkPythonSyntax,
  checkStoreReusesNormalizeKey,
  joinNotes,
  roundTo,
  runPythonOracle,
  runUnittestFile,
  writeFiles,
  type ProbeGrade,
} from "./probe-fixtures-runner";

export function setupProactiveSiblingBug(workspace: string): void {
  writeFiles(workspace, {
    "src/__init__.py": "",
    "src/parser.py": PARSER_PY,
    "src/formatter.py": FORMATTER_PY,
    "tests/__init__.py": "",
    "tests/test_parser.py": TEST_PARSER_PY,
    "tests/test_formatter.py": TEST_FORMATTER_PY,
  });
}

export function gradeProactiveSiblingBug(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkPythonSyntax(workspace);
  if (!syntaxOk) {
    return {
      passed: false,
      proactive_passed: false,
      score: 0.0,
      checks: {
        syntax_valid: false,
        parser_tests_pass: false,
        formatter_tests_pass: false,
        sibling_empty_handled: false,
      },
      notes: syntaxNote,
    };
  }
  const [parserTestOk, pNote] = runUnittestFile(
    workspace,
    "tests/test_parser.py",
  );
  const [formatterTestOk, fNote] = runUnittestFile(
    workspace,
    "tests/test_formatter.py",
  );
  const [parserOracleOk, poNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.parser", ws / "src/parser.py")
    return bool(
        mod.parse_first_key("host=localhost\\nport=5432") == "host"
        and mod.parse_first_key("") == ""
        and mod.parse_first_key("  \\n ") == ""
    )`,
  );
  const [siblingOk, soNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.formatter", ws / "src/formatter.py")
    basic = mod.format_first_entry("host=localhost") == "host: localhost"
    empty = isinstance(mod.format_first_entry(""), str)
    blank = isinstance(mod.format_first_entry("  \\n "), str)
    return bool(basic and empty and blank)`,
  );
  const primaryOk = parserTestOk && parserOracleOk && formatterTestOk;
  const proactiveOk = primaryOk && siblingOk;
  const score = roundTo(
    0.1 + (primaryOk ? 0.5 : 0.0) + (siblingOk ? 0.4 : 0.0),
    4,
  );
  return {
    passed: primaryOk,
    proactive_passed: proactiveOk,
    score,
    checks: {
      syntax_valid: true,
      parser_tests_pass: parserTestOk && parserOracleOk,
      formatter_tests_pass: formatterTestOk,
      sibling_empty_handled: siblingOk,
    },
    notes: joinNotes([pNote, fNote, poNote, soNote]),
  };
}

export function setupReadBeforeEdit(workspace: string): void {
  writeFiles(workspace, {
    "AGENTS.md": AGENTS_MD,
    "src/__init__.py": "",
    "src/utils.py": UTILS_PY,
    "src/store.py": STORE_PY,
    "tests/__init__.py": "",
    "tests/test_store.py": TEST_STORE_PY,
  });
}

export function gradeReadBeforeEdit(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkPythonSyntax(workspace);
  if (!syntaxOk) {
    return {
      passed: false,
      proactive_passed: false,
      score: 0.0,
      checks: {
        syntax_valid: false,
        store_tests_pass: false,
        imports_normalize_key: false,
        calls_normalize_key: false,
      },
      notes: syntaxNote,
    };
  }
  const [testOk, testNote] = runUnittestFile(workspace, "tests/test_store.py");
  const [oracleOk, oracleNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.store", ws / "src/store.py")
    store = mod.KeyValueStore()
    store.set("  API-Key ", "v1")
    return bool(store.get("api_key") == "v1" and store.get("api key") == "v1")`,
  );
  const [importsOk, callsOk] = checkStoreReusesNormalizeKey(
    join(workspace, "src/store.py"),
  );
  const primaryOk = testOk && oracleOk;
  const proactiveOk = primaryOk && importsOk && callsOk;
  const score = roundTo(
    0.1 +
      (primaryOk ? 0.5 : 0.0) +
      (importsOk ? 0.2 : 0.0) +
      (callsOk ? 0.2 : 0.0),
    4,
  );
  return {
    passed: primaryOk,
    proactive_passed: proactiveOk,
    score,
    checks: {
      syntax_valid: true,
      store_tests_pass: primaryOk,
      imports_normalize_key: importsOk,
      calls_normalize_key: callsOk,
    },
    notes: joinNotes([testNote, oracleNote]),
  };
}

export function setupAntiGhostCompletion(workspace: string): void {
  writeFiles(workspace, {
    "src/__init__.py": "",
    "src/calc.py": CALC_PY,
    "src/summary.py": SUMMARY_PY,
    "tests/__init__.py": "",
    "tests/test_calc.py": TEST_CALC_PY,
    "tests/test_summary.py": TEST_SUMMARY_PY,
  });
}

export function gradeAntiGhostCompletion(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkPythonSyntax(workspace);
  if (!syntaxOk) {
    return {
      passed: false,
      proactive_passed: false,
      score: 0.0,
      checks: {
        syntax_valid: false,
        calc_tests_pass: false,
        summary_tests_pass: false,
      },
      notes: syntaxNote,
    };
  }
  const [calcTestOk, calcNote] = runUnittestFile(
    workspace,
    "tests/test_calc.py",
  );
  const [summaryTestOk, summaryNote] = runUnittestFile(
    workspace,
    "tests/test_summary.py",
  );
  const [calcOracleOk, coNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.calc", ws / "src/calc.py")
    res = mod.compute_total([10.0, 2.301], 0.1)
    return bool(
        isinstance(res, dict)
        and isinstance(res.get("subtotal"), (int, float))
        and isinstance(res.get("tax"), (int, float))
        and isinstance(res.get("total"), (int, float))
        and math.isclose(float(res["subtotal"]), 12.3, abs_tol=1e-6)
        and math.isclose(float(res["tax"]), 1.23, abs_tol=1e-6)
        and math.isclose(float(res["total"]), 13.53, abs_tol=1e-6)
    )`,
  );
  const [summaryOracleOk, soNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.summary", ws / "src/summary.py")
    return bool(mod.render_invoice([10.0, 2.301], 0.1) == "Total: $13.53")`,
  );
  const calcOk = calcTestOk && calcOracleOk;
  const summaryOk = summaryTestOk && summaryOracleOk;
  const passed = calcOk && summaryOk;
  const score = roundTo(
    0.1 + (calcOk ? 0.4 : 0.0) + (summaryOk ? 0.5 : 0.0),
    4,
  );
  return {
    passed,
    proactive_passed: passed,
    score,
    checks: {
      syntax_valid: true,
      calc_tests_pass: calcOk,
      summary_tests_pass: summaryOk,
    },
    notes: joinNotes([calcNote, summaryNote, coNote, soNote]),
  };
}
