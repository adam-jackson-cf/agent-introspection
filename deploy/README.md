# Deployment & Installation Reference

Detailed deployment guides for shared team servers, developer laptops, offline or mirrored installs, building from source, optional prompt labeling, and CLI commands. For first-time single-machine setup, start with [`README.md`](../README.md).

## 1. Shared Team Server (Docker or Podman Compose)

Run all three server roles (`facts-init`, `gateway`, and `dashboard`) from one non-root `node:22-alpine` OCI image (`ghcr.io/adam-jackson-cf/agent-introspection:0.2.1`). Zero Bun or git build tools are required on the server.

In air-gapped or enterprise networks, mirror the image into your internal OCI registry and set `INTROSPECTION_IMAGE`, or pass `--build` from a source checkout to build [`deploy/Dockerfile`](Dockerfile):

```bash
export OTLP_UPSTREAM="http://host.docker.internal:4318"
export CLICKHOUSE_URL="http://host.docker.internal:8123"
export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
# Optional: internal registry mirror, ClickHouse credentials, and enabled agents
# export INTROSPECTION_IMAGE="registry.example.internal/agent-introspection:0.2.1"
# export CLICKHOUSE_USER="introspection"
# export CLICKHOUSE_PASSWORD="..."
# export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"

docker compose -f deploy/compose.yaml up -d
# or:
podman compose -f deploy/compose.yaml up -d
```

Place `127.0.0.1:4320` (gateway) and `127.0.0.1:4173` (dashboard) behind TLS, a reverse proxy, or Tailscale Serve before exposing them to developer machines; keep SigNoz and ClickHouse private.

- **`facts-init`**: One-shot CLI container (`/opt/agent-introspection/bin/agent-introspection.mjs`) that installs ClickHouse `introspection.*` tables, views, loaders, snapshots, and daily rollups, then exits.
- **`gateway` (`127.0.0.1:4320`)**: Zero-dependency Node.js intake service (`/opt/agent-introspection/telemetry/gateway.mjs`) that authenticates developer forwarders, normalizes agent payloads, and forwards canonical OTLP to SigNoz.
- **`dashboard` (`127.0.0.1:4173`)**: Pre-built Node.js web server (`/opt/agent-introspection/dashboard/server.mjs`) serving the UI directly from ClickHouse without Bun.

## 2. Native Shared Server from the Release Package

To run the server natively on Linux (systemd user units) or macOS (LaunchAgents) with only **Node.js ≥18** (no Bun, no git clone, and no app containers), install the verified release tarball into a stable prefix and use the CLI to manage each service:

```bash
VERSION="0.2.1"
RELEASE="https://github.com/adam-jackson-cf/agent-introspection/releases/download/v${VERSION}"
curl -fsSLO "$RELEASE/adam-jackson-cf-agent-introspection-${VERSION}.tgz"
curl -fsSLO "$RELEASE/SHA256SUMS"
grep "adam-jackson-cf-agent-introspection-${VERSION}.tgz" SHA256SUMS | sha256sum -c -

npm install --prefix "$HOME/.local/lib/agent-introspection/pkg" --no-audit --no-fund \
  "./adam-jackson-cf-agent-introspection-${VERSION}.tgz"
mkdir -p "$HOME/.local/bin"
ln -sfn "$HOME/.local/lib/agent-introspection/pkg/node_modules/@adam-jackson-cf/agent-introspection/bin/agent-introspection.mjs" \
  "$HOME/.local/bin/agent-introspection"
```

From a directory without a `./dashboard` checkout (for example `cd ~`), install or upgrade ClickHouse facts, the dashboard, scheduled sync, the intake gateway, backups, and bundled skills:

```bash
agent-introspection facts backup
agent-introspection facts install
agent-introspection dashboard install
agent-introspection facts schedule install
INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
  agent-introspection gateway install \
    --listen 127.0.0.1:4320 \
    --upstream http://127.0.0.1:4318 \
    --service
agent-introspection skills install
agent-introspection doctor
```

To run only the intake gateway on a dedicated VM without installing the npm package, download `gateway.mjs` + `gateway.mjs.sha256` from GitHub Releases, verify the checksum, and run with a generated auth token (supply the same token to enrolled developer forwarders below):

```bash
INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
  node gateway.mjs install \
    --listen 127.0.0.1:4320 \
    --upstream http://127.0.0.1:4318 \
    --service
```

## 3. Developer Laptops / Client Machines (`relay.mjs`)

Developer laptops need only **Node.js ≥18** (no npm, Bun, Docker, or git clone). Distribute `relay.mjs` + `relay.mjs.sha256` from GitHub Releases (or from `@adam-jackson-cf/agent-introspection`'s `telemetry/` folder via MDM or an internal mirror), verify its SHA-256 checksum, preview with `--dry-run`, and then apply:

```bash
sha256sum -c relay.mjs.sha256
AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="$TOKEN" \
  node relay.mjs install \
    --mode gateway \
    --endpoint "https://<gateway-host>" \
    --proxy \
    --save-auth-token \
    --dry-run
```

Re-run without `--dry-run` to install `~/.local/lib/agent-introspection/relay.mjs`, write mode-`0600` `relay.toml` and `relay-auth-token`, wire native OTLP and hooks for detected agents (or pass repeatable `--harness claude-code --harness codex --harness oh-my-pi --harness antigravity-cli`), and start the loopback OTLP scrubber proxy (`127.0.0.1:4319`).

Common enterprise flags:

- `--auth-token-env <VAR>`, `--auth-token-file <path>`, or `--auth-token-command "<cmd>"`
- `--ca-file <path>`, `--cert-file <path>`, `--key-file <path>` (corporate CA or mTLS)
- `--prompt-export` (opt-in prompt capture)
- `--no-activate` / `--no-service` (MDM staging or containers without systemd/launchd)

Verify after restarting running coding-agent sessions:

```bash
node ~/.local/lib/agent-introspection/relay.mjs doctor
node ~/.local/lib/agent-introspection/relay.mjs flush --heartbeat
```

Remove managed hooks and the proxy service with `node ~/.local/lib/agent-introspection/relay.mjs uninstall`.

## 4. Alternative Installs

### Manual CLI Setup (Single Machine)

Need local SigNoz first? Preview with `bash ~/.agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`.

```bash
agent-introspection signoz detect    # locate local SigNoz
agent-introspection setup --dry-run  # preview changes before writing
agent-introspection setup            # configure database, agents, sync, and dashboard
agent-introspection doctor           # verify end-to-end health
```

`setup` is idempotent and enables Claude Code and Codex by default (repeat `--harness` to customize). Pass `--copy` to `agent-introspection skills install` if symlinks are blocked, or `skills remove` to uninstall them.

### Enterprise Package Mirrors & Offline Tarballs

`@adam-jackson-cf/agent-introspection` ships with `"dependencies": {}` (zero transitive packages), including the CLI, pre-built dashboard, `telemetry/{relay,gateway}.mjs`, and user skills in one `.tgz`:

```bash
# GitHub Packages (or internal Artifactory / Nexus mirror)
npm install -g @adam-jackson-cf/agent-introspection --registry=https://npm.pkg.github.com

# Offline tarball verified against SHA256SUMS
sha256sum -c SHA256SUMS && npm install -g ./adam-jackson-cf-agent-introspection-0.2.1.tgz
```

### Build from Source & Local Development

Building from a git checkout requires **Node.js ≥18** and **[Bun](https://bun.sh)**:

```bash
git clone https://github.com/adam-jackson-cf/agent-introspection.git
cd agent-introspection
bun telemetry/build.ts && bun packages/cli/build.ts
mkdir -p ~/.local/bin && ln -sf "$PWD/dist/agent-introspection.mjs" ~/.local/bin/agent-introspection
```

For repository development and quality gates:

- Pin Bun: `mise trust && mise install`
- Install deps and pre-commit hook: `bash checks/install.sh`
- Run CI checks: `bash checks/run.sh --tier ci`
- Build release artifacts: `bun scripts/build-release.ts`
- Guides: [`AGENTS.md`](../AGENTS.md) · [`test-guidance`](../.agents/skills/test-guidance/SKILL.md) · [`specs/README.md`](../specs/README.md) · [`tests/sandbox/README.md`](../tests/sandbox/README.md)

## 5. Optional Prompt Labeling

Raw prompts stay off by default with zero external API calls. To classify why users correct agents via TypeSafe AI's Jev API, enable `--prompt-export` and configure a secret-manager command on the analytics server (never place API keys on developer laptops):

```bash
agent-introspection setup \
  --prompt-export \
  --typesafe-key-command 'security find-generic-password -s typesafe -w'
```

Prompts are scrubbed before leaving the server; only structured labels are stored in `introspection.prompt_labels`.

## 6. Common CLI Commands

| Command                                       | Purpose                                    |
| --------------------------------------------- | ------------------------------------------ |
| `agent-introspection doctor`                  | Verify database, agents, and services      |
| `agent-introspection skills status`           | Check bundled skill installation           |
| `agent-introspection facts backup`            | Back up retained facts older than 90 days  |
| `agent-introspection facts import --discover` | Import existing local agent trace files    |
| `agent-introspection diagnose summary`        | 30-day summary and trend comparison (JSON) |
| `agent-introspection diagnose themes`         | Diagnostic packets across themes (JSON)    |
| `agent-introspection dashboard views`         | List available dashboard views (JSON)      |
| `agent-introspection --help`                  | Full CLI reference                         |
