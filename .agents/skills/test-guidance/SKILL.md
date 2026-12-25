---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier          | Selection                                                                                                                                                                                   | Resources                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| T1            | `bun test packages/ migration/ checks/` (pure offline unit, property, and golden-corpus regression tests) and `bun run --cwd dashboard test` (≥74% fn / ≥84% line LCOV, incl. `fast-check`) | Fake adapters, temp dirs, in-process only            |
| T2 (headless) | `bun test telemetry/`, CLI bundle & boundary tests (`dist/agent-introspection.mjs` on Node.js ≥18), plus offline `clickhouse-local` SQL smoke (`checks/clickhouse_local_smoke.ts`)          | Local builds, subprocesses, sockets, loopback HTTP   |
| T2 (browser)  | `bun run --cwd dashboard test:ui-properties` (Bombadil; `:deep` / `:live` in `dashboard/package.json`)                                                                                      | Synthetic loopback dashboard server, headless Chrome |
| T3            | `*.deferred.ts` ClickHouse-backed tests (`dashboard/**/*.deferred.ts`, `packages/**/*.deferred.ts`) and `lever` ([sandbox](../../../tests/sandbox/README.md))                               | Docker-backed ClickHouse (`install` or `lever`)      |

## Prevention hierarchy & conceptual testing

When fixing a defect or hardening a subsystem, prevent the **entire class of future errors** using the highest-leverage mechanism first:

1. **Type & program design first**: Make invalid states unrepresentable at compile time (domain types, template-literal types like `SignalId`, narrowed `Harness` unions, named option objects instead of positional `string` parameters, and algebraically derived test seeds instead of hand-duplicated totals).
2. **Repo-wide static gates & lints second**: Encode structural, security, SQL, workflow, and React invariants once in [`oxlint.config.ts`](../../../oxlint.config.ts) or `checks/` (`architecture.ts`, `sql_lint.ts`, `sql_schema.ts`, `signal_refs.ts`, `workflow_security.ts`) so every current and future module is checked automatically. Whenever a module is decomposed into a directory, verify every static check scans the whole directory rather than a single barrel file.
3. **Conceptual, property-based (`fast-check`), and algebraic/contract tests third**: Assert universal laws across generated input spaces (round-trip, conservation, boundedness, monotonicity, fail-closed/no-throw on arbitrary adversarial inputs, every-branch SQL invariants) rather than single hardcoded examples.
4. **No scenario-specific unit tests**: Do not add point regression unit tests that pin one specific bug string, one hardcoded branch count, or single-row component markup already covered by view/UX or Bombadil UI-property suites when a type constraint, static rule, or `fast-check` property covers the whole class. Reserve targeted behavioral tests for stateful or protocol boundaries (sockets, file permissions, locks, auth gates, database integration) and state the general invariant being proved.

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
