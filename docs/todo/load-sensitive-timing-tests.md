# Load-sensitive timing tests

Track: neither priority track; this keeps the commit hook reliable for both.

## Problem

Two T2 tests fail when the machine is heavily loaded, although nothing they cover is broken. Each passes on its
own, and CI passes. A failure blocks the commit hook, which runs all of T2, so other work on the same machine (for
example other repositories' quality runs) can block a commit in this one.

## Evidence

- `tests/test_harness_config_binary_versions.py`: both tests failed in the commit hook on 2026-11-30 while the load
  average was 16 to 42 (other projects' quality runs were active). `test_each_version_probe_is_bounded_and_reads_no_stdin`
  asserts the wall-clock time of a whole `harness list` run: `assert elapsed < doctor_harness.VERSION_TIMEOUT_SECONDS + 5`
  (10 s), and the run measured 10.03 s. `test_harness_list_reports_status_enablement_the_binary_and_its_version` runs
  fake shell binaries under the real 5 s `VERSION_TIMEOUT_SECONDS` (`src/agent_introspection/doctor_harness.py:22`),
  which a loaded machine can exceed. Run alone, the file passed (2 passed in 7.4 s).
- `tests/test_hooks_runtime_scripts.py::test_shim_hands_stdin_to_a_detached_cli_and_prints_nothing`: waits for a detached
  process with at most 100 polls of a 0.05 s `sleep` subprocess (`_pause`), about 5 s in all. It failed twice under the same
  load and then passed 6 of 6 runs once the load dropped.
- Both were seen during the setup-repo-proofs alignment work (PRs #31 to #36); none of those changes touches the code these
  tests run.

## Proposed change

Follow `.agents/skills/testing-approach/references/flaky-tests.md`.

- Version probes: pass the version timeout into the probe as a production input (for example on the version runner the
  CLI already takes), so the tests can use a short timeout for the hanging binary and a generous one for the others, and
  assert that the hanging probe is reported as timed out rather than measuring the whole run's wall-clock time.
- Detached shim: wait on the outcome rather than a fixed poll budget, for example with a deadline well above any normal
  run (such as 30 s) that ends as soon as the file appears, so a slow machine only makes the test slower.
- Raising a timeout or loosening an assertion only to get a pass is not a fix; each change must keep the test failing
  when the behaviour breaks (a probe that never times out, a shim that never hands stdin over).

## Acceptance check

- Each test still fails against a deliberate break of the behaviour it covers.
- The three tests pass 20 of 20 runs while the machine is under heavy CPU load (for example several parallel
  `bash scripts/run-ci-quality-gates.sh t1` runs in other checkouts).
- `bash scripts/run-ci-quality-gates.sh t2` stays within its 15 min budget.
