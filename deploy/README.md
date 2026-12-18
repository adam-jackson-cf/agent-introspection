# Containerized Host & Enterprise Deployment

Run the Agent Introspection analytics host (`gateway`, `dashboard`, and `facts-init`) with **Docker Compose** or **Podman Compose**, and enroll developer laptops using only **Node.js ≥18** and `relay.mjs`.

## 1. Analytics Host (Docker or Podman Compose)

Ensure the pre-built bundles exist if deploying from a source checkout (`bun telemetry/build.ts && bun packages/cli/build.ts && bun run --cwd dashboard build`), then configure your SigNoz collector and ClickHouse endpoints (local or enterprise):

```bash
export OTLP_UPSTREAM="http://host.docker.internal:4318"
export CLICKHOUSE_URL="http://host.docker.internal:8123"
export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
# Optional: ClickHouse credentials and enabled harnesses
# export CLICKHOUSE_USER="introspection"
# export CLICKHOUSE_PASSWORD="..."
# export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"
```

Start the stack:

```bash
docker compose -f deploy/compose.yaml up -d
# or:
podman compose -f deploy/compose.yaml up -d
```

- **Telemetry Gateway (`127.0.0.1:4320`)**: zero-dependency Node.js service (`telemetry/dist/gateway.mjs`) authenticating client relays and emitting canonical OTLP to SigNoz. Put behind TLS/reverse proxy or Tailscale Serve before exposing to laptops.
- **Web Dashboard (`127.0.0.1:4173`)**: pre-built Node.js server (`dashboard/dist/server.mjs`) serving the 10-view UI directly from ClickHouse with no Bun runtime required.
- **`facts-init`**: one-shot zero-dependency Node.js ≥18 container (`dist/agent-introspection.mjs`) that installs ClickHouse `introspection.*` tables, views, 1-minute/hourly loaders, snapshot refreshers, and daily rollup refreshers, then exits.
- **Optional Jev prompt labeling**: off by default; to enable, pass `--prompt-export` on producer relays and run `agent-introspection facts sync` (or `facts classify`) on an analytics host with `[labels] typesafe_key_command` configured (calls `https://api.typesafe.ai/v1/systemone` with egress-redacted prompts and writes labels only).

### Standalone Telemetry Gateway VM (Node.js ≥18 Only)

To run `gateway.mjs` natively as a macOS LaunchAgent or Linux systemd user service without containers, copy `telemetry/dist/gateway.mjs` (verify against `gateway.mjs.sha256`) and run:

```bash
INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
  node gateway.mjs install \
    --listen 127.0.0.1:4320 \
    --upstream http://127.0.0.1:4318 \
    --service
```

## 2. Developer Laptops / Producer Machines (Node.js ≥18 Only)

Copy `telemetry/dist/relay.mjs` (verify against `telemetry/dist/relay.mjs.sha256`), preview with `--dry-run`, then apply:

```bash
AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="<token>" \
  node relay.mjs install \
    --mode gateway \
    --endpoint "https://<gateway-host>" \
    --proxy \
    --save-auth-token \
    --dry-run
```

Re-run without `--dry-run` to install `~/.local/lib/agent-introspection/relay.mjs`, write `0600` `relay.toml` and `relay-auth-token`, wire native OTLP + hooks for all detected harnesses (or pass repeatable `--harness claude-code --harness codex --harness oh-my-pi --harness antigravity-cli`), and start the loopback OTLP scrubber proxy (`127.0.0.1:4319`).

Common enterprise options:

- `--auth-token-env <VAR>`, `--auth-token-file <path>`, or `--auth-token-command "<cmd>"`
- `--ca-file <path>`, `--cert-file <path>`, `--key-file <path>` (corporate CA / mTLS)
- `--prompt-export` (opt-in prompt capture)
- `--no-activate` / `--no-service` (MDM staging or container environments without launchd/systemd)

Verify after restarting running agent sessions:

```bash
node ~/.local/lib/agent-introspection/relay.mjs doctor
node ~/.local/lib/agent-introspection/relay.mjs flush --heartbeat
```

Remove managed hooks and the proxy service with `node ~/.local/lib/agent-introspection/relay.mjs uninstall`.
