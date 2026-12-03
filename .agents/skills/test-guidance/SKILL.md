---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier | Selection                                                                                | Resources                                                  |
| ---- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| T1   | Pytest `not boundary and not deferred`, plus dashboard Bun tests                         | Fake adapters, temporary files, and in-process behavior    |
| T2   | Pytest `(boundary or deferred) and not (boundary and deferred)`                          | Local builds, subprocesses, sockets, and loopback services |
| T3   | Pytest `boundary and deferred`, dashboard `*.deferred.ts`, and the lever isolation proof | Docker-backed ClickHouse, launched by `install` or `lever` |

Use both `boundary` and `deferred` for Python tests requiring Docker-backed ClickHouse. The existing selection includes a lone `deferred` marker in T2. Use `*.deferred.ts` for ClickHouse-backed dashboard tests so Bun's default discovery excludes them.

Python's `tests/support/home_guard.py` redirects home and XDG directories and rejects writes to real user data. `tests/support/tier_guard.py` blocks process and network access in test setup, call, and teardown for unmarked tests. `dashboard/t1-guard.ts` is preloaded by Bun and blocks subprocess, server, and network APIs.

## Gates

- `bash scripts/install-quality-gates.sh` prepares locked dependencies and sets the hook. Stage all changes and clear unstaged and untracked files before committing.
- `bash scripts/run-ci-quality-gates.sh --tier commit` runs static checks, both T1 suites under a 120-second live budget, and affected T2. Runtime or shared infrastructure changes select all T2.
- `bash scripts/run-ci-quality-gates.sh --tier ci` runs static checks, full T1 and T2, and the online dependency audit under a 300-second live budget. Set `CI_GATE_OFFLINE=1` or `UV_OFFLINE=1` for a prepared offline checkout. `--skip-audit` disables the audit without changing test selection.
- The Python line coverage floor is 85%. The dashboard floors are 60% functions and 39% lines across Bun's LCOV counters.
- T3 runs in GitHub Actions on pushes to `main`, a weekly schedule, and manual dispatch.

## Runbooks

- [Writing tests](references/writing-tests.md)
- [Boundary tests](references/boundary-tests.md)
- [Flaky tests](references/flaky-tests.md)
- [Suite maintenance](references/suite-maintenance.md)
- [Golden files](references/golden-files.md)
