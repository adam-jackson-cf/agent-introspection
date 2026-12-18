# Containerized Host & Enterprise Deployment

Run the Agent Introspection analytics host (`facts-init`, `gateway`, and `dashboard`) with **Docker Compose** or **Podman Compose** from one minimal non-root `node:22-alpine` OCI image, and enroll developer laptops using only **Node.js ≥18** and `relay.mjs`.

## 1. Analytics Host (Docker or Podman Compose)

`deploy/compose.yaml` defaults to `ghcr.io/adam-jackson-cf/agent-introspection:0.1.0` (zero Bun or git build artifacts on the server). In air-gapped or enterprise environments, mirror the image into your internal OCI registry and set `INTROSPECTION_IMAGE`, or build locally from `deploy/Dockerfile`:

```bash
export OTLP_UPSTREAM="http://host.docker.internal:4318"
export CLICKHOUSE_URL="http://host.docker.internal:8123"
export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
# Optional: internal registry mirror, ClickHouse credentials, and enabled harnesses
# export INTROSPECTION_IMAGE="registry.example.internal/agent-introspection:0.1.0"
# export CLICKHOUSE_USER="introspection"
# export CLICKHOUSE_PASSWORD="..."
# export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"
```

Start the stack (add `--build` to build `deploy/Dockerfile` from a source checkout):

```bash
docker compose -f deploy/compose.yaml up -d
# or:
podman compose -f deploy/compose.yaml up -d
```

- **Minimal OCI image (`deploy/Dockerfile`)**: multi-stage build producing a non-root `node:22-alpine` runtime containing only `/opt/agent-introspection/{bin,telemetry,dashboard,skills}` (zero `node_modules`, zero Bun, zero double-embedded telemetry bundles).
- **Telemetry Gateway (`127.0.0.1:4320`)**: zero-dependency Node.js service (`/opt/agent-introspection/telemetry/gateway.mjs`) authenticating client relays and emitting canonical OTLP to SigNoz. Put behind TLS/reverse proxy or Tailscale Serve before exposing to laptops.
- **Web Dashboard (`127.0.0.1:4173`)**: pre-built Node.js server (`/opt/agent-introspection/dashboard/server.mjs`) serving the UI directly from ClickHouse with no Bun runtime required.
- **`facts-init`**: one-shot CLI container (`/opt/agent-introspection/bin/agent-introspection.mjs`) that installs ClickHouse `introspection.*` tables, views, 1-minute/hourly loaders, snapshot refreshers, and daily rollup refreshers, then exits.
- **Optional Jev prompt labeling**: off by default; to enable, pass `--prompt-export` on producer relays and run `agent-introspection facts sync` (or `facts classify`) on an analytics host with `[labels] typesafe_key_command` configured (calls `https://api.typesafe.ai/v1/systemone` with egress-redacted prompts and writes labels only).

### Standalone Telemetry Gateway VM (Node.js ≥18 Only)

To run `gateway.mjs` natively as a macOS LaunchAgent or Linux systemd user service without containers, download `gateway.mjs` + `gateway.mjs.sha256` from GitHub Releases (or copy `telemetry/gateway.mjs` from the installed `@adam-jackson-cf/agent-introspection` package), verify its SHA-256 checksum, and run:

```bash
INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
  node gateway.mjs install \
    --listen 127.0.0.1:4320 \
    --upstream http://127.0.0.1:4318 \
    --service
```

## 2. Developer Laptops / Producer Machines (Node.js ≥18 Only)

Distribute `relay.mjs` + `relay.mjs.sha256` from GitHub Releases (or from `@adam-jackson-cf/agent-introspection`'s `telemetry/` directory via MDM or an internal artifact mirror), verify its SHA-256 checksum, preview with `--dry-run`, then apply:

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

## 3. Enterprise CLI Package Rollout (`@adam-jackson-cf/agent-introspection`)

The scoped npm package has `"dependencies": {}` (zero transitive packages) and ships the CLI, pre-built dashboard, sibling `telemetry/{relay,gateway}.mjs`, and user-facing skills in a single `.tgz` tarball:

```bash
# Mirror the release .tgz into Artifactory / Nexus / GitHub Packages, then install globally:
npm install -g @adam-jackson-cf/agent-introspection
# Register onboarding and diagnostic skills (use --copy if symlinks are disallowed by MDM):
agent-introspection skills install --dry-run
agent-introspection skills install
```
