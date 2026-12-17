---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier          | Selection                                                                                                                                                                                                                  | Resources                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| T1            | Pytest `not boundary and not deferred` (≥85% line cov, incl. Hypothesis properties & Quint spec checks), `bun run --cwd dashboard test` (≥74% fn / ≥84% line LCOV, incl. `fast-check`), plus deferred Bun syntax pre-check | Fake adapters, `tmp_path`, in-process only           |
| T2 (headless) | Pytest `(boundary or deferred) and not (boundary and deferred)` (incl. offline `clickhouse-local` SQL smoke), plus `bun test telemetry/`                                                                                   | Local builds, subprocesses, sockets, loopback HTTP   |
| T2 (browser)  | `bun run --cwd dashboard test:ui-properties` (Bombadil; `:deep` / `:live` in `dashboard/package.json`)                                                                                                                     | Synthetic loopback dashboard server, headless Chrome |
| T3            | Pytest `boundary and deferred`, `dashboard/**/*.deferred.ts`, and `lever` ([sandbox](../../../tests/sandbox/README.md))                                                                                                    | Docker-backed ClickHouse (`install` or `lever`)      |

## Isolation rules

- Keep T1 pure and offline: use fake adapters and `tmp_path`, never real home/XDG paths, subprocesses, or network sockets (enforced by `tests/support/tier_guard.py`, `home_guard.py`, and `dashboard/t1-guard.ts`).
- Mark pytest subprocess/socket/loopback tests `@pytest.mark.boundary`; add `@pytest.mark.deferred` only when Docker-backed ClickHouse is required (a lone `@pytest.mark.deferred` without `boundary` is blocked from subprocess/network access).
- Name ClickHouse-backed dashboard tests `*.deferred.ts`; run `telemetry/` tests from repo root under T2.
- Sanitize `env=` manually when spawning custom subprocesses (remove inherited `GIT_*` env vars).
- Keep fixtures under `tests/fixtures/` small, synthetic, and free of credentials, personal paths, or real telemetry.

## Gates & commands

- `bash checks/run.sh --tier edit`: fast edit-loop verification — all 18 `static` gates (including `sql_lint` and `sqlglot`-backed `sql_schema`) + budgeted T1 (120s).
- `bash checks/run.sh --tier commit`: staged-only tree check + `static` + budgeted T1 + affected headless T2 (any staged change outside markdown and isolated non-check test files runs all headless T2).
- `bash checks/run.sh --tier ci`: budgeted (300s) `static` + full T1 & headless T2 + offline `clickhouse-local` SQL smoke (`checks.clickhouse_local_smoke`) + dependency audit (skips browser T2; set `CI_GATE_OFFLINE=1` / `UV_OFFLINE=1` offline, or pass `--skip-audit`).
- Single targets: `bash checks/run.sh prepare` (`--prepare-only`), `static`, `t1`, `t2` (includes browser T2), `lever`, `install`, or `check <name> [path ...]` (e.g., `check sql_schema`, `check ui_properties`).
- Formal specs & autofix: run Quint specs via [`specs/README.md`](../../../specs/README.md); autofix formatting/lint via `bash checks/fix.sh`.
