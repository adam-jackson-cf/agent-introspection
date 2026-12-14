---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier          | Selection                                                                                                            | Resources                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| T1            | Pytest `not boundary and not deferred`, plus `bun run --cwd dashboard test`                                          | Fake adapters, `tmp_path`, in-process only           |
| T2 (headless) | Pytest `(boundary or deferred) and not (boundary and deferred)`, plus `bun test telemetry/`                          | Local builds, subprocesses, sockets, loopback HTTP   |
| T2 (browser)  | `bun run --cwd dashboard test:ui-properties` (Bombadil; `:deep` / `:live` in `dashboard/package.json`)               | Synthetic loopback dashboard server, headless Chrome |
| T3            | Pytest `boundary and deferred`, `dashboard/**/*.deferred.ts`, and `lever` ([sandbox](../../tests/sandbox/README.md)) | Docker-backed ClickHouse (`install` or `lever`)      |

## Isolation rules

- Keep T1 pure and offline: use fake adapters and `tmp_path`, never real home/XDG paths, subprocesses, or network sockets.
- Mark pytest subprocess/socket/loopback tests `@pytest.mark.boundary`; add `@pytest.mark.deferred` only when Docker-backed ClickHouse is required (a lone `@pytest.mark.deferred` without `boundary` is blocked from subprocess/network access).
- Name ClickHouse-backed dashboard tests `*.deferred.ts`; run `telemetry/` tests from repo root under T2.
- Sanitize `env=` manually when spawning custom subprocesses (remove inherited `GIT_*` env vars).
- Keep fixtures under `tests/fixtures/` small, synthetic, and free of credentials, personal paths, or real telemetry.

## Gates & commands

- `bash checks/run.sh --tier commit`: staged-only tree check + `static` + budgeted T1 + affected T2 (any staged change outside markdown and isolated non-check test files runs all headless T2).
- `bash checks/run.sh --tier ci`: `static` + budgeted full T1 & headless T2 + dependency audit (skips browser T2; set `CI_GATE_OFFLINE=1` / `UV_OFFLINE=1` offline, or pass `--skip-audit`).
- Single targets: `bash checks/run.sh static`, `t1`, `t2` (includes browser T2), `lever`, `install`, or `check <name> [path ...]` (e.g., `check ui_properties`).
- Autofix formatting/lint: `bash checks/fix.sh`.
