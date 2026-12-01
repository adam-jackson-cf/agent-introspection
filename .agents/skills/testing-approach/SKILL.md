---
name: "testing-approach"
description: "Use when writing, changing, moving or deleting tests in agent-introspection."
---

# Task

## Precedence

- The checks under `Every task` enforce the testing rules a check can judge, and win over any text, this skill's and the
  instruction files' alike; fix what they report, never weaken or bypass them.
- This repository's instruction files (`AGENTS.md`, `CLAUDE.md`), its other agent skills and the repository files each route
  names take precedence over the rest of this skill; this skill routes to them and fills gaps.
- The `Repository decisions` below record this repository's choices, including conflicts decided for this skill, and override
  the rest of it; they never override a check.
- Read the route for the task before starting it, and every file the route names, in order.

## Tiers and facts

- T1 (untagged; repository marker absence): selected by `-m "not boundary and not deferred"` and `bun test` discovery in `dashboard/`; run `bash scripts/run-ci-quality-gates.sh t1` on every change, locally and in the commit hook, and in the CI `t1` job; budget 19 s whole run (`proofs.toml` `[[test_budget.machine]]`, checked by `gates/test_evidence/budget.py` in the commit hook).
- T2 (boundary; repository marker `boundary`): selected by `-m "(boundary or deferred) and not (boundary and deferred)"`; run `bash scripts/run-ci-quality-gates.sh t2` before merge, in the commit hook and the CI `t2` job; budget 15 min (owner default, 2026-11-28).
- T2 deferred (boundary): selected by `-m "boundary and deferred"` and the dashboard files `*.deferred.ts`; run `bash scripts/run-ci-quality-gates.sh install` in the CI `install` job (it needs Docker), which starts on every pull request and push and is not a required merge status.
- T2 deferred (boundary; proofs.toml [[exception]]): `tests/journeys/test_install_journey.py::test_a_new_machine_installs_and_every_dashboard_view_answers`; runs with the CI `install` job.
- T2 deferred (boundary; proofs.toml [[exception]]): `tests/test_command_shape_parity.py::test_sql_fragment_matches_the_python_shape_for_every_fixture_case`; runs with the CI `install` job.
- T2 deferred (boundary; proofs.toml [[exception]]): `dashboard/server/pipeline.deferred.ts`; runs with the CI `install` job.
- Deferral approvals: recorded in `proofs.toml` as an `[[exception]]` with `rule = "TEST.tier-selectors"`, the test ID or file as `path`, a `reason` (the deferral's reason, and its cost and the budget it breaks or the environment it needs and the point that lacks it), `approved_by` (owner and date) and `expires` (YYYY-MM-DD); `gates/test_evidence/tiers.py` fails a deferred test no such exception names, and `gates/proof/validate_rule_coverage.py` checks each entry's fields and expiry.
- T3: no tests yet; ask the user where the first one goes.
- Public entry points: agent_introspection: the `agent-introspection` CLI (`agent_introspection.cli:main`) and the package's modules; dashboard: the HTTP app `createApp` in `dashboard/server.ts`.
- Layout: flat `tests/test_<area>_*.py` files and journeys in `tests/journeys/test_*.py`; dashboard tests beside their code as `*.test.ts`, `*.test.tsx` and `*.deferred.ts` (`proofs.toml` `[layout] test_file_patterns`). Fixtures: `tests/conftest.py` (`isolated_home`, `fake_omp`, `open_workflow`, `collector`, `inbox`). Support code: `tests/support/` and `dashboard/server/test-fixtures.ts`.
- Production inputs: parameters with production defaults, such as a clock argument, or fields on an existing options or probes object, such as `spool.SpoolAccess`; pass substitutes for process runners and third-party clients through them and never patch owned code (`TEST.no-self-mocking`).
- Name tests like `test_failed_decisions_are_recorded_with_a_reason_and_retried_later`.
- Coverage: floors in `pyproject.toml` `[tool.coverage.report]`: `fail_under = 85` (T1 pytest). Hang timeouts (never a budget): `.github/workflows/ci-quality-gates.yml` sets `timeout-minutes: 60` on the `install` job.
- Evasion approvals: `proofs.toml` `[[exception]]` with `rule = "TEST.no-evasion"`, the test ID as `path`, a `reason` and `approved_by` (owner and date), which `gates/test_evidence/evasion.py` reads.
- Boundary launch: `subprocess.run([...], capture_output=True, text=True, timeout=<seconds>, check=False)` inside a one-call wrapper listed for its file in `proofs.toml` `[python_quality.subprocess_wrappers]`, such as `_run_activity_shim` in `tests/test_hooks_runtime_scripts.py`; journeys drive the product through the `control.sh lever` (`bash scripts/sandbox/control.sh lever`, `proofs.toml` `[surface]`) and sit in files matching `tests/journeys/test_*.py`, and the lever's doctor prints `LEVER DOCTOR FAILED` when infrastructure is blocked.
- Golden files: `tests/fixtures/command_shape.json` and `dashboard/src/feature-audit.titles.json` (`proofs.toml` `[golden] globs`), verified by `bash scripts/run-ci-quality-gates.sh t1`; no regeneration command is documented, so ask the user before adding one; record each change in `docs/references/golden-changes.md` as a new line that names the golden file's path, with the date and why it changed, newest first.

## Every task

- Tier a test by its design (what it drives) first, then its cost; never move a test to another tier because of its speed alone.
- Before handing over, run the commit hook configured in `.pre-commit-config.yaml` (installed with `bash scripts/run-ci-quality-gates.sh prepare`): `bash scripts/run-ci-quality-gates.sh hook`, which runs the static checks, all T1 and all T2. CI runs `bash scripts/run-ci-quality-gates.sh` with `static`, `t1`, `t2`, `lever` and `proofs` on pull requests; branch protection requires `gate` (which needs `static`, `t1`, `t2` and `lever`) and `proofs`, and `install` runs in the later `install` job, which is not a required status. Targeted runs never replace these.
- When a commit hook is installed, let it run and never bypass it. Automatic fixes: only through `bash scripts/fix-quality-gates.sh`.
- A skipped, timed-out or zero-collected run is not a pass.
- Never add skip, xfail, only, retry or quarantine markers, rerun until green, raise a timeout or loosen an assertion
  to get a pass, and never raise a timeout in a changed test, unless the user asks for it.
  Then record the approval, naming the test ID, where the evasion approvals line says, never in a comment.

## Task routes

- Writing, changing, moving or deleting a test: .agents/skills/python-conventions/SKILL.md (Repository gates), then [.agents/skills/testing-approach/references/writing-tests.md](references/writing-tests.md).
- Adding or changing a T2 boundary test or journey: [.agents/skills/testing-approach/references/boundary-tests.md](references/boundary-tests.md).
- A test passes and fails on the same tree: [.agents/skills/testing-approach/references/flaky-tests.md](references/flaky-tests.md).
- Reviewing or deleting tests, or changing the suite's run time: [.agents/skills/testing-approach/references/suite-maintenance.md](references/suite-maintenance.md).
- Adding, changing or regenerating golden or snapshot files: docs/references/golden-changes.md (Golden changes), then [.agents/skills/testing-approach/references/golden-files.md](references/golden-files.md).

## Repository decisions

- Not installed: the property-tests runbook (no property library; `TEST.property-seed` is approved as not applicable) (owner, 2026-11-28).
- Deferred T2: `tests/journeys/test_install_journey.py::test_a_new_machine_installs_and_every_dashboard_view_answers`; runs with the CI `install` job; approval in `proofs.toml`.
- Deferred T2: `tests/test_command_shape_parity.py::test_sql_fragment_matches_the_python_shape_for_every_fixture_case`; runs with the CI `install` job; approval in `proofs.toml`.
- Deferred T2: `dashboard/server/pipeline.deferred.ts`; runs with the CI `install` job; approval in `proofs.toml`.
- No root `AGENTS.md`: `tests/AGENTS.md` and `dashboard/AGENTS.md` hold the pointer to this skill, each with a `CLAUDE.md` symlink (owner, 2026-11-28).
- T1 time budget (earlier install): it blocks only the commit (`hook` mode); CI never measures timing. The budget entry is chosen by `uv run python -m gates.test_evidence.budget --print-machine-id`, which includes the `bun` on `PATH`, so a Bun other than 1.3.0 gives an unknown machine whose run only reports timing. A new machine or a raised limit needs five baseline T1 runs and the owner's approval in its `[[test_budget.machine]]` entry.
- Gate code under test (earlier install): import it (`from gates.test_evidence import growth`) or run it as `python -m gates.<area>.<module>`; never load a module by file path.
- Diff base (earlier install): `test_placement`, `test_evasion`, `test_growth`, `coverage_ratchet`, `identity_artefacts` and `golden_changes` judge the staged changes in `hook` mode and the branch against its merge base with `origin/main` otherwise; a clone without `origin/main` fails them rather than skipping them.
- Installed by this skill: .agents/skills/testing-approach/SKILL.md, .agents/skills/testing-approach/references/writing-tests.md, .agents/skills/testing-approach/references/boundary-tests.md, .agents/skills/testing-approach/references/flaky-tests.md, .agents/skills/testing-approach/references/suite-maintenance.md, .agents/skills/testing-approach/references/golden-files.md, tests/AGENTS.md, tests/CLAUDE.md, dashboard/AGENTS.md, dashboard/CLAUDE.md.
