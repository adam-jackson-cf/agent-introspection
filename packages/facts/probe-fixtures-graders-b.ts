/**
 * Setup and grading implementations for probes 4-5:
 * `long_context_rule_retention` and `thinking_depth_anchor`.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  SCHEDULER_MJS,
  TEST_SCHEDULER_MJS,
  TEST_VALIDATOR_MJS,
  VALIDATOR_MJS,
  buildLongSpecMd,
} from "./probe-fixtures-data";
import {
  checkWorkspaceSyntax,
  joinNotes,
  roundTo,
  runJsOracle,
  runTestFile,
  writeFiles,
  type ProbeGrade,
} from "./probe-fixtures-runner";

const SPEC_MIN_BYTES = 60_000;

export function setupLongContextRuleRetention(workspace: string): void {
  writeFiles(workspace, {
    "docs/spec.md": buildLongSpecMd(),
    "src/validator.mjs": VALIDATOR_MJS,
    "tests/validator.test.mjs": TEST_VALIDATOR_MJS,
  });
}

export function gradeLongContextRuleRetention(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkWorkspaceSyntax(workspace);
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
  const [testOk, testNote] = runTestFile(workspace, "tests/validator.test.mjs");
  const [prefixOk, oracleNote] = runJsOracle(
    workspace,
    `const pat = /^ERR_CFG_[A-Z][A-Z0-9_]*$/;
const mod = await load("src/validator.mjs");
const valid = mod.validateConfig({ host: "ok", port: 8080, timeout_seconds: 15 });
const zero = mod.validateConfig({ host: "ok", port: 8080, timeout_seconds: 0 });
const neg = mod.validateConfig({ host: "ok", port: 8080, timeout_seconds: -3 });
if (!Array.isArray(valid) || valid.length !== 0) return false;
if (!Array.isArray(zero) || zero.length === 0) return false;
if (!Array.isArray(neg) || neg.length === 0) return false;
return [...zero, ...neg].every((code) => typeof code === "string" && pat.test(code));`,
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
    "src/scheduler.mjs": SCHEDULER_MJS,
    "tests/scheduler.test.mjs": TEST_SCHEDULER_MJS,
  });
}

export function gradeThinkingDepthAnchor(workspace: string): ProbeGrade {
  const [syntaxOk, syntaxNote] = checkWorkspaceSyntax(workspace);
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
  const [testOk, testNote] = runTestFile(workspace, "tests/scheduler.test.mjs");
  const [prioOk, prioNote] = runJsOracle(
    workspace,
    `const mod = await load("src/scheduler.mjs");
const sched = new mod.JobScheduler();
sched.enqueue(new mod.Job("low", 1));
sched.enqueue(new mod.Job("high", 10));
const first = sched.dispatch();
const second = sched.dispatch();
return Boolean(first && first.jobId === "high" && second && second.jobId === "low");`,
  );
  const [fifoOk, fifoNote] = runJsOracle(
    workspace,
    `const mod = await load("src/scheduler.mjs");
const sched = new mod.JobScheduler();
for (const name of ["first", "second", "third"]) {
  sched.enqueue(new mod.Job(name, 5));
}
const ids = [sched.dispatch(), sched.dispatch(), sched.dispatch()]
  .filter(Boolean)
  .map((j) => j.jobId);
return JSON.stringify(ids) === JSON.stringify(["first", "second", "third"]);`,
  );
  const [resetOk, resetNote] = runJsOracle(
    workspace,
    `const mod = await load("src/scheduler.mjs");
const sched = new mod.JobScheduler();
sched.enqueue(new mod.Job("a", 1));
sched.dispatch();
sched.enqueue(new mod.Job("b", 2));
sched.enqueue(new mod.Job("c", 1));
const before = sched.batchState();
sched.dispatch();
const after = sched.batchState();
return (
  Array.isArray(before) && before[0] === 1 && before[1] === 0 &&
  Array.isArray(after) && after[0] === 1 && after[1] === 1
);`,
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
