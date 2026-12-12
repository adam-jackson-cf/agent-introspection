---
name: test-guidance
description: Write and maintain deterministic Agent Introspection tests and run the appropriate quality gate.
---

# Test guidance

| Tier | Selection                                                                                                                                                                                                         | Resources                                              |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| T1   | Pytest `not boundary and not deferred`, plus `bun run --cwd dashboard test`                                                                                                                                       | Fake adapters, `tmp_path`, in-process behavior         |
| T2   | Pytest `(boundary or deferred) and not (boundary and deferred)` (includes `tests/hooks/test_edge_parity_and_resilience.py`, which runs `bun checks/build_edge.ts --check` and `bun test edge/test/ ingest/test/`) | Local builds, subprocesses, sockets, loopback services |
| T3   | Pytest `boundary and deferred`, `dashboard/**/*.deferred.ts`, and `lever` isolation proof                                                                                                                         | Docker-backed ClickHouse (`install` or `lever`)        |

## Isolation rules

- Keep T1 tests pure and offline: use fake adapters and `tmp_path`, never real user home/XDG paths, subprocesses, or network sockets.
- In pytest, every test **without** `@pytest.mark.boundary` is blocked from subprocess/network access by `tier_guard` (including a lone `@pytest.mark.deferred`). Use `@pytest.mark.boundary` for local subprocess/socket/loopback tests, and add `@pytest.mark.deferred` only when Docker-backed ClickHouse is required.
- In Bun, `dashboard/t1-guard.ts` preloads only when running under `--cwd dashboard` (blocking subprocess/server/network APIs and redirecting `HOME`/`XDG_*`). Name ClickHouse-backed dashboard tests `*.deferred.ts`; `edge/test/` and `ingest/test/` run from repo root under T2.
- Pytest's autouse `isolated_home` fixture strips inherited `GIT_*` env vars automatically; sanitize `env=` manually only when constructing custom subprocess environments or non-pytest Bun tests.
- Keep checked-in fixtures under `tests/fixtures/` small, synthetic, and free of credentials, personal paths, or real telemetry.

## Gates & commands

- `bash checks/run.sh --tier commit`: staged-only tree check + `static` + budgeted T1 + affected T2 (runtime/shared infra changes select all T2).
- `bash checks/run.sh --tier ci`: `static` + full T1 & T2 + dependency audit (`CI_GATE_OFFLINE=1` / `UV_OFFLINE=1` for offline checkouts; `--skip-audit` skips the online audit).
- Single targets: `bash checks/run.sh static`, `t1`, `t2`, `lever`, `install`, or `check <name> [path ...]`.
- Autofix formatting/lint: `bash checks/fix.sh`.
- After editing `edge/src/` or `ingest/src/`, rebuild bundles with `bun checks/build_edge.ts` and verify with `bun test edge/test/ ingest/test/`.
