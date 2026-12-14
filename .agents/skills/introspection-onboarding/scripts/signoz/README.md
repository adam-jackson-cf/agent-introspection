# SigNoz files

Opt-in files for a local Foundry-managed SigNoz. Agent Introspection never applies them automatically and never reconfigures an existing SigNoz: connect to the one you have instead (`agent-introspection signoz detect`, then `agent-introspection doctor`).

| File                                  | Purpose                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| `install-signoz.sh`                   | guided install of a new SigNoz (Foundry), run only when the user asks for one     |
| `docker-compose.clickhouse-http.yaml` | Compose override publishing ClickHouse HTTP, OTLP, and the UI on `127.0.0.1` only |
| `otel-collector-opencode-filter.yaml` | collector processors dropping opencode's plumbing spans and its SQL text          |

## `install-signoz.sh`

- Run with `--dry-run` first; it checks prerequisites and prints the plan without changing anything.
- Refuses (`exit 3`) if a SigNoz/ClickHouse container, `signoz` Compose project, `signoz-*` volume, or any of ports `4317`, `4318`, `8123`, `8080` is already present. Exits `1` on missing requirements (needs Docker Compose `2.24.4+`), remote Docker daemon, or non-empty `--dir`.
- Installs via Foundry with pinned images and SHA-256-verified `foundryctl`, applying `docker-compose.clickhouse-http.yaml` so SigNoz binds strictly to `127.0.0.1`.
- `--dir` (default `${XDG_DATA_HOME:-~/.local/share}/agent-introspection/signoz`) holds `casting.yaml`, `pours/`, and `bin/foundryctl`. Stop with `docker compose -f <dir>/pours/deployment/compose.yaml down` (`-v` deletes data).

## The override and the filter

Both modify SigNoz, so applying either is the user's decision.

### Applying the override

`install-signoz.sh` starts new installs with it. On an existing Foundry install, recreate with:

```bash
docker compose -f pours/deployment/compose.yaml -f pours/deployment/docker-compose.clickhouse-http.yaml up -d
```

Revert by running the same command without the override file (data stays in volumes). Keep ClickHouse HTTP on loopback — Foundry's default ClickHouse user has no password.

### Applying the filter

1. Add the two processors from `otel-collector-opencode-filter.yaml` to `casting.yaml` under `spec.ingester.spec.config.data."ingester.yaml"` (`processors:` and first in `service.pipelines.traces.processors`, preserving existing processors since YAML lists replace whole).
2. Re-forge and recreate **with the loopback override preserved**:

   ```bash
   <dir>/bin/foundryctl forge -f casting.yaml -p pours --no-ledger --no-updater
   docker compose -f pours/deployment/compose.yaml -f pours/deployment/docker-compose.clickhouse-http.yaml up -d --force-recreate
   ```

Revert by removing both processors and recreating the same way (already-dropped spans are not recovered).

The override binds OTLP and UI ports to `127.0.0.1` via Compose `!override` (Docker Compose `2.24.4+`). For additional machines using the **direct-OTLP** path (not needed for the recommended Telemetry Gateway `:4320` path), delete the override's collector entry so `:4318` is reachable, then recreate the stack.
