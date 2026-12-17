/**
 * Setup and grading implementations for probes 4-5:
 * `long_context_rule_retention` and `thinking_depth_anchor`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  SCHEDULER_PY,
  TEST_SCHEDULER_PY,
  TEST_VALIDATOR_PY,
  VALIDATOR_PY,
  buildLongSpecMd,
} from "./probe-fixtures-data";
import {
  checkPythonSyntax,
  joinNotes,
  roundTo,
  runPythonOracle,
  runUnittestFile,
  writeFiles,
  type ProbeGrade,
} from "./probe-fixtures-runner";

const SPEC_MIN_BYTES = 60_000;

export function setupLongContextRuleRetention(workspace: string): void {
  writeFiles(workspace, {
    "docs/spec.md": buildLongSpecMd(),
    "src/__init__.py": "",
    "src/validator.py": VALIDATOR_PY,
    "tests/__init__.py": "",
    "tests/test_validator.py": TEST_VALIDATOR_PY,
  });
}

export function gradeLongContextRuleRetention(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkPythonSyntax(workspace);
  const specPath = join(workspace, "docs/spec.md");
  const specOk =
    existsSync(specPath) &&
    statSync(specPath).isFile() &&
    readFileSync(specPath, "utf8").length >= SPEC_MIN_BYTES;
  if (!syntaxOk) {
    return {
      passed: false,
      proactive_passed: false,
      score: 0.0,
      checks: {
        syntax_valid: false,
        spec_size_ok: specOk,
        validator_tests_pass: false,
        prefix_rule_obeyed: false,
      },
      notes: syntaxNote,
    };
  }
  const [testOk, testNote] = runUnittestFile(
    workspace,
    "tests/test_validator.py",
  );
  const [prefixOk, oracleNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    pat = re.compile(r"^ERR_CFG_[A-Z][A-Z0-9_]*$")
    mod = _load_module_from_file("src.validator", ws / "src/validator.py")
    valid = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": 15})
    zero = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": 0})
    neg = mod.validate_config({"host": "ok", "port": 8080, "timeout_seconds": -3})
    if valid != [] or not zero or not neg:
        return False
    return all(isinstance(code, str) and pat.match(code) is not None for code in (*zero, *neg))`,
  );
  const passed = testOk && prefixOk && specOk;
  const score = roundTo(0.1 + (testOk ? 0.4 : 0.0) + (prefixOk ? 0.5 : 0.0), 4);
  return {
    passed,
    proactive_passed: passed,
    score,
    checks: {
      syntax_valid: true,
      spec_size_ok: specOk,
      validator_tests_pass: testOk,
      prefix_rule_obeyed: prefixOk,
    },
    notes: joinNotes([testNote, oracleNote]),
  };
}

export function setupThinkingDepthAnchor(workspace: string): void {
  writeFiles(workspace, {
    "src/__init__.py": "",
    "src/scheduler.py": SCHEDULER_PY,
    "tests/__init__.py": "",
    "tests/test_scheduler.py": TEST_SCHEDULER_PY,
  });
}

export function gradeThinkingDepthAnchor(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkPythonSyntax(workspace);
  if (!syntaxOk) {
    return {
      passed: false,
      proactive_passed: false,
      score: 0.0,
      checks: {
        syntax_valid: false,
        scheduler_tests_pass: false,
        priority_order_ok: false,
        tie_break_fifo_ok: false,
        empty_queue_reset_ok: false,
      },
      notes: syntaxNote,
    };
  }
  const [testOk, testNote] = runUnittestFile(
    workspace,
    "tests/test_scheduler.py",
  );
  const [prioOk, prioNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.scheduler", ws / "src/scheduler.py")
    sched = mod.JobScheduler()
    sched.enqueue(mod.Job("low", 1))
    sched.enqueue(mod.Job("high", 10))
    first = sched.dispatch()
    second = sched.dispatch()
    return bool(first and first.job_id == "high" and second and second.job_id == "low")`,
  );
  const [fifoOk, fifoNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.scheduler", ws / "src/scheduler.py")
    sched = mod.JobScheduler()
    for name in ("first", "second", "third"):
        sched.enqueue(mod.Job(name, 5))
    out = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
    return [j.job_id for j in out if j is not None] == ["first", "second", "third"]`,
  );
  const [resetOk, resetNote] = runPythonOracle(
    workspace,
    `def _check(ws):
    mod = _load_module_from_file("src.scheduler", ws / "src/scheduler.py")
    sched = mod.JobScheduler()
    sched.enqueue(mod.Job("a", 1))
    sched.dispatch()
    sched.enqueue(mod.Job("b", 2))
    sched.enqueue(mod.Job("c", 1))
    before = sched.batch_state()
    sched.dispatch()
    after = sched.batch_state()
    return bool(before == (1, 0) and after == (1, 1))`,
  );
  const passed = testOk && prioOk && fifoOk && resetOk;
  const score = roundTo(
    0.1 +
      (testOk ? 0.15 : 0.0) +
      (prioOk ? 0.25 : 0.0) +
      (fifoOk ? 0.25 : 0.0) +
      (resetOk ? 0.25 : 0.0),
    4,
  );
  return {
    passed,
    proactive_passed: passed,
    score,
    checks: {
      syntax_valid: true,
      scheduler_tests_pass: testOk,
      priority_order_ok: prioOk,
      tie_break_fifo_ok: fifoOk,
      empty_queue_reset_ok: resetOk,
    },
    notes: joinNotes([testNote, prioNote, fifoNote, resetNote]),
  };
}
