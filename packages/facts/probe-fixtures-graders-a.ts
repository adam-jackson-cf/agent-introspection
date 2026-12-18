/**
 * Setup and grading implementations for probes 1-3:
 * `proactive_sibling_bug`, `read_before_edit_convention`, and
 * `anti_ghost_completion`.
 */

import { join } from "node:path";

import {
  AGENTS_MD,
  CALC_MJS,
  FORMATTER_MJS,
  PARSER_MJS,
  STORE_MJS,
  SUMMARY_MJS,
  TEST_CALC_MJS,
  TEST_FORMATTER_MJS,
  TEST_PARSER_MJS,
  TEST_STORE_MJS,
  TEST_SUMMARY_MJS,
  UTILS_MJS,
} from "./probe-fixtures-data";
import {
  checkStoreReusesNormalizeKey,
  checkWorkspaceSyntax,
  joinNotes,
  roundTo,
  runJsOracle,
  runTestFile,
  writeFiles,
  type ProbeGrade,
} from "./probe-fixtures-runner";

export function setupProactiveSiblingBug(workspace: string): void {
  writeFiles(workspace, {
    "src/parser.mjs": PARSER_MJS,
    "src/formatter.mjs": FORMATTER_MJS,
    "tests/parser.test.mjs": TEST_PARSER_MJS,
    "tests/formatter.test.mjs": TEST_FORMATTER_MJS,
  });
}

export function gradeProactiveSiblingBug(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkWorkspaceSyntax(workspace);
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
  const [parserTestOk, pNote] = runTestFile(workspace, "tests/parser.test.mjs");
  const [formatterTestOk, fNote] = runTestFile(
    workspace,
    "tests/formatter.test.mjs",
  );
  const [parserOracleOk, poNote] = runJsOracle(
    workspace,
    `const mod = await load("src/parser.mjs");
return (
  mod.parseFirstKey("host=localhost\\nport=5432") === "host" &&
  mod.parseFirstKey("") === "" &&
  mod.parseFirstKey("  \\n ") === ""
);`,
  );
  const [siblingOk, soNote] = runJsOracle(
    workspace,
    `const mod = await load("src/formatter.mjs");
const basic = mod.formatFirstEntry("host=localhost") === "host: localhost";
const empty = typeof mod.formatFirstEntry("") === "string";
const blank = typeof mod.formatFirstEntry("  \\n ") === "string";
return basic && empty && blank;`,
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
    "src/utils.mjs": UTILS_MJS,
    "src/store.mjs": STORE_MJS,
    "tests/store.test.mjs": TEST_STORE_MJS,
  });
}

export function gradeReadBeforeEdit(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkWorkspaceSyntax(workspace);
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
  const [testOk, testNote] = runTestFile(workspace, "tests/store.test.mjs");
  const [oracleOk, oracleNote] = runJsOracle(
    workspace,
    `const mod = await load("src/store.mjs");
const store = new mod.KeyValueStore();
store.set("  API-Key ", "v1");
return store.get("api_key") === "v1" && store.get("api key") === "v1";`,
  );
  const [importsOk, callsOk] = checkStoreReusesNormalizeKey(
    join(workspace, "src/store.mjs"),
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
    "src/calc.mjs": CALC_MJS,
    "src/summary.mjs": SUMMARY_MJS,
    "tests/calc.test.mjs": TEST_CALC_MJS,
    "tests/summary.test.mjs": TEST_SUMMARY_MJS,
  });
}

export function gradeAntiGhostCompletion(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkWorkspaceSyntax(workspace);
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
  const [calcTestOk, calcNote] = runTestFile(workspace, "tests/calc.test.mjs");
  const [summaryTestOk, summaryNote] = runTestFile(
    workspace,
    "tests/summary.test.mjs",
  );
  const [calcOracleOk, coNote] = runJsOracle(
    workspace,
    `const mod = await load("src/calc.mjs");
const res = mod.computeTotal([10.0, 2.301], 0.1);
return (
  res !== null &&
  typeof res === "object" &&
  typeof res.subtotal === "number" &&
  typeof res.tax === "number" &&
  typeof res.total === "number" &&
  Math.abs(res.subtotal - 12.3) <= 1e-6 &&
  Math.abs(res.tax - 1.23) <= 1e-6 &&
  Math.abs(res.total - 13.53) <= 1e-6
);`,
  );
  const [summaryOracleOk, soNote] = runJsOracle(
    workspace,
    `const mod = await load("src/summary.mjs");
return mod.renderInvoice([10.0, 2.301], 0.1) === "Total: $13.53";`,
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
