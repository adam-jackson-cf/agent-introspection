# Install sandbox

Tests installing the committed `HEAD` as a new machine would see it, without touching this one:

- **`verify`** is the scripted install journey (`setup --dry-run`, `setup`, synthetic Claude Code hook event, `facts sync`, dashboard views, `doctor`, rerun `setup`, teardown).
- **`agent`** launches a fresh Claude Code session to install from the clone via the README and onboarding skill, writing `state/agent-transcript.jsonl` and `state/agent-report.md`.

```bash
root=$(bash tests/sandbox/control.sh create)   # needs Docker (Docker Desktop or OrbStack)
bash tests/sandbox/control.sh verify "$root"
bash tests/sandbox/control.sh agent "$root" --model sonnet --budget 5
bash tests/sandbox/control.sh run "$root" 'agent-introspection doctor'
bash tests/sandbox/control.sh destroy "$root"
```

Without local Docker, `create --docker-ssh USER@HOST` runs the ClickHouse container on another host over non-interactive SSH while keeping the sandbox, CLI, and agent session local; `destroy` closes both forwards and removes the container.

Run `verify` and `agent` on separate sandboxes, and commit first because the sandbox clones `HEAD`. Primary CI runs on the self-hosted `ci-gate` (`nuc-ci`) runner; GitHub Actions (`.github/workflows/ci-quality-gates.yml`, manual `workflow_dispatch` with `confirm_run=true` only — disabled by default) can also run these T3 gates on Linux (GitHub's macOS runners have no Docker): `lever` runs `bash checks/run.sh lever` (`check lever_isolation`), and `install` runs `bash checks/run.sh install` (`pytest -m "boundary and deferred"` plus `dashboard/**/*.deferred.ts`).

## The lever (host-isolation proof)

`bash tests/sandbox/control.sh lever --data-dir DIR --evidence-dir DIR [--docker-ssh USER@HOST]` runs `create`, `verify` (including `facts verify` against the sandbox ClickHouse), and `destroy` in one command so `checks/run.sh lever` can prove the full install lifecycle leaves no leftover processes, ports, or files on the host. Missing tools or Docker exit 3 (`LEVER DOCTOR FAILED: <reason>`), which counts as blocked infrastructure rather than a test failure. Evidence (`create`/`verify`/`destroy` logs, `state/`, and `ports`) stays in `--evidence-dir` after cleanup.

## Isolation caveats

Commands run inside the sandbox cannot touch this machine's launchd, systemd, Docker, or harness configs (`create` itself starts a disposable `ai-sandbox-*` ClickHouse container on this machine's Docker daemon unless `--docker-ssh` is used, and `destroy` removes it). `uv` and `bun` share their usual caches and the network is not isolated: `verify` passes random loopback ports, and `agent` refuses to start while a SigNoz answers on `127.0.0.1:8123` or `:4318` unless given `--allow-local-signoz`.

## What it cannot show

- A real SigNoz: the stub holds only the columns the facts store reads and receives no real producer telemetry, so `doctor`'s `telemetry` checks warn.
- A real launchd or systemd: the schedule never fires, and stand-ins check job quoting only as far as they mimic the real tools.
- A live harness: hook delivery is exercised with one synthetic event.

## Portable producer/gateway journey (no Docker required)

`tests/journeys/test_producer_node_only_journey.py` (T2 `boundary`) tests the Node-only enterprise producer flow without Docker or Python on `PATH`: starts `gateway.mjs` with Bearer auth, installs `relay.mjs` from a single file into a clean `HOME`, starts the loopback scrubber proxy, runs `relay.mjs doctor`, delivers scrubbed hook and native OTLP payloads with secret canaries through the gateway, verifies zero canary leakage, and runs `relay.mjs uninstall`.
