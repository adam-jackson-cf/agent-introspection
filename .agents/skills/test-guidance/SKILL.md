---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier          | Selection                                                                                                                                                                                                    | Resources                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| T1            | `bun test packages/ migration/ checks/` (pure offline unit, property, and golden-corpus parity tests), `bun run --cwd dashboard test` (≥74% fn / ≥84% line LCOV, incl. `fast-check`), plus syntax pre-checks | Fake adapters, temp dirs, in-process only            |
| T2 (headless) | `bun test telemetry/`, CLI bundle & boundary tests (`dist/agent-introspection.mjs` on Node.js ≥18), plus offline `clickhouse-local` SQL smoke (`checks/clickhouse_local_smoke.ts`)                           | Local builds, subprocesses, sockets, loopback HTTP   |
| T2 (browser)  | `bun run --cwd dashboard test:ui-properties` (Bombadil; `:deep` / `:live` in `dashboard/package.json`)                                                                                                       | Synthetic loopback dashboard server, headless Chrome |
| T3            | `*.deferred.ts` ClickHouse-backed tests (`dashboard/**/*.deferred.ts`, `packages/**/*.deferred.ts`) and `lever` ([sandbox](../../../tests/sandbox/README.md))                                                | Docker-backed ClickHouse (`install` or `lever`)      |

## Isolation rules

- Keep T1 pure and offline: use fake adapters and temp directories (`mkdtempSync`), never real home/XDG paths, subprocesses, or network sockets (enforced by `dashboard/t1-guard.ts` and test harness guards).
- Keep subprocess/socket/loopback tests under T2 (e.g., `telemetry/` tests run from repo root under T2, and CLI bundle boundary checks); name Docker-backed ClickHouse tests `*.deferred.ts` so they run under T3.
- Sanitize `env` manually when spawning custom subprocesses (remove inherited `GIT_*` env vars).
- Keep fixtures under `tests/fixtures/` small, synthetic, and free of credentials, personal paths, or real telemetry.

## Gates & commands

- `bash checks/run.sh --tier edit`: fast edit-loop verification — TypeScript (`tsc --noEmit`), `oxlint --deny-warnings`, `prettier`, `markdownlint-cli2`, `architecture.ts`, `sql_lint`, `sql_schema`, and budgeted T1 (120s).
- `bash checks/run.sh --tier commit`: staged-only tree check + `static` + budgeted T1 + affected headless T2 (any staged change outside markdown and isolated non-check test files runs all headless T2).
- `bash checks/run.sh --tier ci`: budgeted (300s) `static` + full T1 & headless T2 + offline `clickhouse-local` SQL smoke (`checks/clickhouse_local_smoke.ts`) + dependency audit (skips browser T2; set `CI_GATE_OFFLINE=1` offline, or pass `--skip-audit`).
- Single targets: `bash checks/run.sh prepare` (`--prepare-only`), `static`, `t1`, `t2` (includes browser T2), `lever`, `install`, or `check <name> [path ...]` (e.g., `check sql_schema`, `check ui_properties`).
- Formal specs & autofix: run Quint specs via [`specs/README.md`](../../../specs/README.md); autofix formatting/lint via `bash checks/fix.sh`.
