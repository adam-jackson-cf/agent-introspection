# Agent Introspection

**See where your AI coding agents cause friction and user frustration, lose time, burn tokens, break rules, or expose data — and fix the root causes.**

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg?style=flat-square)
![Runtime](https://img.shields.io/badge/runtime-node.js%2018%2B%20zero--dep-green.svg?style=flat-square)
![Dashboard](https://img.shields.io/badge/dashboard-node.js%20%2B%20react-lightgrey.svg?style=flat-square)
![CLI](https://img.shields.io/badge/cli-agent--introspection-orange.svg?style=flat-square)
![Platform](https://img.shields.io/badge/platform-local%20%7C%20self--hosted%20SigNoz-purple.svg?style=flat-square)

Agent Introspection collects activity from **Claude Code**, **Codex**, **Oh-My-Pi**, and **Antigravity CLI** into a self-hosted ClickHouse database (via SigNoz). Humans explore trends in a web dashboard; coding agents query the same data through a JSON CLI.

## How It Works

```text
Coding Agents (Claude Code, Codex, Oh-My-Pi, Antigravity CLI)
  └──> Local Collector (strips secrets and buffers events offline)
         └──> Analytics Host (normalizes agents into one shared schema)
                └──> Self-Hosted SigNoz & ClickHouse (sanitized history)
                       ├──> Web Dashboard (humans zoom out to spot trends)
                       └──> JSON CLI (coding agents zoom in on failures)
```

- **Fair comparisons**: Normalizes enabled agents into one schema and hides metrics not every enabled agent reports.
- **Private by default**: Scrubs code edits, tool outputs, and secrets before storage and egress; raw prompts stay off unless opted in.
- **Root causes, not just counts**: Surfaces friction, rework, skipped tests, rule drift, context bloat, and secret exposure against your own baseline.
- **Local or team-wide**: Runs on one machine, or scales to a fleet of laptops (Node.js ≥18 + one script) feeding a shared host.

## Getting Started

The recommended setup is **agent-guided**: install the zero-dependency package (CLI, pre-built dashboard, telemetry bundles, and skills) and let your coding agent walk you through onboarding.

1. **Install the package and register the skills** (macOS or Linux, **Node.js ≥18** only — no Bun or git clone):

   ```bash
   # From GitHub Releases (or mirror the .tgz into Artifactory / Nexus / GitHub Packages)
   npm install -g https://github.com/adam-jackson-cf/agent-introspection/releases/latest/download/adam-jackson-cf-agent-introspection-0.1.0.tgz
   agent-introspection skills install
   ```

   Pass `--dry-run` to preview skill links or `--copy` in locked-down/MDM environments where symlinks are restricted. For air-gapped `.tgz`, GitHub Packages, or source installs, see below.

2. **Ask your coding agent to onboard this machine** (Claude Code, Codex, Oh-My-Pi, or Antigravity CLI):

   > Use the introspection-onboarding skill to set up Agent Introspection on this machine.

   What the onboarding skill does:
   - **Inspects first**: Detects an existing SigNoz/ClickHouse (only offers to install one if none is found and you confirm) and checks installed coding agents.
   - **Confirms your choices**: Asks which harnesses to enable (`claude-code` and `codex` by default; `oh-my-pi` and `antigravity-cli` opt-in), whether to keep prompt export / Jev labeling off (default), and any non-default ports or remote endpoints.
   - **Previews before writing**: Runs `agent-introspection setup --dry-run` so you review the config diff and every planned file change before applying (existing files are backed up and unrelated hooks preserved).
   - **Configures and verifies**: Installs ClickHouse tables and views, wires hooks and sync, starts the pre-built dashboard service, and verifies end-to-end health with `agent-introspection doctor`.

3. **Restart running agent sessions** and open the dashboard at `http://127.0.0.1:4173`.

## Dependencies by Setup

| Setup                                | Required                                                                 | Not Required                      |
| ------------------------------------ | ------------------------------------------------------------------------ | --------------------------------- |
| **Single machine (package)**         | Node.js ≥18 (Docker or Podman Compose only if installing SigNoz locally) | Bun, git clone                    |
| **Single machine (from source)**     | Node.js ≥18, [Bun](https://bun.sh)                                       | —                                 |
| **Developer laptop (fleet relay)**   | Node.js ≥18 only (`relay.mjs`)                                           | npm, Bun, Docker, git clone       |
| **Central host (containers)**        | Docker or Podman Compose, reachable SigNoz & ClickHouse                  | Bun, git clone (uses OCI image)   |
| **Standalone gateway VM**            | Node.js ≥18 only (`gateway.mjs`)                                         | npm, Bun, Docker                  |
| **Prompt labeling (off by default)** | TypeSafe AI API key via secret manager on the analytics host only        | Never placed on developer laptops |

## Reference & Advanced Setup

<details>
<summary>What it analyzes (dashboard views & diagnostic themes)</summary>

Deterministic SQL, git, and local session analysis across **13 themes**, compared against your prior baseline:

- **Friction & handoff**: Interrupts, permission denials, abandoned sessions, and short-interval restarts.
- **Verification & guardrails**: Local test/lint catch rates vs. CI failures, `--no-verify` bypasses, slow hooks, and forgotten rules.
- **Codebase & delivery**: Joins telemetry with git churn, complexity, and PR/CI outcomes (metadata only, no source code).
- **Models, context & spend**: Cost drivers, cache efficiency, subagent overhead, and shifts after model or harness updates.
- **Session safety**: Separates real credential leaks from harmless test-fixture matches across sessions and tools.

All 13 themes: verification, rules & instructions, tooling & MCP, models & agents, context & caching, multi-agent topology, codebase health, friction & handoff, cost & spend, guardrails & hooks, env & sandbox, telemetry integrity, and session safety.

</details>

<details>
<summary>Manual CLI Setup, Enterprise Package Mirrors & Source Installs</summary>

**Enterprise registries & air-gapped installs** — `@adam-jackson-cf/agent-introspection` ships with `"dependencies": {}` (zero transitive packages):

```bash
# GitHub Packages (or point @adam-jackson-cf:registry at internal Artifactory / Nexus)
npm install -g @adam-jackson-cf/agent-introspection --registry=https://npm.pkg.github.com

# Air-gapped / offline tarball verified against SHA256SUMS
sha256sum -c SHA256SUMS
npm install -g ./adam-jackson-cf-agent-introspection-0.1.0.tgz

# Without npm at all (hardened hosts)
tar -xzf adam-jackson-cf-agent-introspection-0.1.0.tgz
node package/bin/agent-introspection.mjs --help
```

**Manual CLI setup (without an agent)** — need local SigNoz first? Run `bash ~/.agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`:

```bash
agent-introspection signoz detect    # locate local SigNoz
agent-introspection setup --dry-run  # preview changes before writing
agent-introspection setup            # configure database, agents, sync, and dashboard
agent-introspection doctor           # verify end-to-end health
```

Idempotent and safe to re-run; backs up edited files and enables Claude Code + Codex by default (repeat `--harness` to customize). Remove managed skills anytime with `agent-introspection skills remove`.

**Build from a git checkout** (requires [Bun](https://bun.sh)):

```bash
git clone https://github.com/adam-jackson-cf/agent-introspection.git
cd agent-introspection
bun telemetry/build.ts && bun packages/cli/build.ts
mkdir -p ~/.local/bin && ln -sf "$PWD/dist/agent-introspection.mjs" ~/.local/bin/agent-introspection
```

</details>

<details>
<summary>Team / Enterprise Deployment (central host + developer laptops)</summary>

Run one central analytics host from the minimal non-root `node:22-alpine` OCI image (`ghcr.io/adam-jackson-cf/agent-introspection`, or mirror into your internal registry) and enroll developer laptops with only Node.js ≥18 and `relay.mjs`. Full options in [`deploy/README.md`](deploy/README.md).

1. **Central analytics host** (Docker or Podman Compose — zero git build steps or Bun on the server):

   ```bash
   export OTLP_UPSTREAM="http://signoz.example.internal:4318"
   export CLICKHOUSE_URL="https://clickhouse.example.internal:8443"
   export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
   export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"
   # Optional: point at your internal OCI registry mirror
   # export INTROSPECTION_IMAGE="registry.example.internal/agent-introspection:0.1.0"

   docker compose -f deploy/compose.yaml up -d
   ```

   Expose the gateway (`127.0.0.1:4320`) behind corporate TLS / reverse proxy or Tailscale Serve; keep SigNoz and ClickHouse private.

2. **Developer laptops (Node.js ≥18 only)**: distribute `relay.mjs` (+ `relay.mjs.sha256`) from GitHub Releases or the package's `telemetry/` directory, verify its checksum, preview, then apply:

   ```bash
   AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="$TOKEN" \
     node relay.mjs install \
       --mode gateway \
       --endpoint "https://gateway.example.internal" \
       --proxy \
       --save-auth-token \
       --dry-run
   ```

   Re-run without `--dry-run`, restart agent sessions, and verify with `node ~/.local/lib/agent-introspection/relay.mjs doctor`.

</details>

<details>
<summary>Optional: Prompt Labeling (off by default)</summary>

Raw prompts are off by default and no external API calls are made. To classify _why_ users correct agents (e.g., model mistakes vs. tooling friction) via TypeSafe AI's Jev API:

1. Enable prompt export on agents (`--prompt-export` during setup or relay install).
2. Configure a secret-manager command on the analytics host (API keys are never stored in plaintext):

   ```bash
   agent-introspection setup \
     --prompt-export \
     --typesafe-key-command 'security find-generic-password -s typesafe -w'
   ```

Prompts are scrubbed before leaving the host, and only structured labels are stored in ClickHouse.

</details>

<details>
<summary>Common CLI Commands</summary>

```bash
agent-introspection doctor                  # full health check across database, agents, and services
agent-introspection skills status           # check bundled agent skills installation
agent-introspection facts import --discover # discover & import existing local harness trace files
agent-introspection diagnose summary        # 30-day summary and trend comparison (JSON)
agent-introspection diagnose themes         # diagnostic packets across all 13 themes (JSON)
agent-introspection dashboard views         # list available dashboard views (JSON)
agent-introspection --help                  # full CLI reference
```

</details>

<details>
<summary>Contributing & Local Development</summary>

- Pin Bun: `mise trust && mise install` ([mise](https://mise.jdx.dev))
- Install deps & commit hook: `bash checks/install.sh`
- Run CI checks locally: `bash checks/run.sh --tier ci`
- Build release tarball & fleet bundles: `bun scripts/build-release.ts`
- Guides: [`AGENTS.md`](AGENTS.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md) · [`specs/README.md`](specs/README.md) · [`tests/sandbox/README.md`](tests/sandbox/README.md)

</details>

## Go Deeper

- **[Deployment Guide](deploy/README.md)** — OCI image, Compose stack, standalone gateway VMs, and laptop rollout.
- **[Architecture & Dev Pipeline](docs/architecture.html)** — Interactive topology, telemetry pipeline, privacy guardrails, and pre-commit-to-merge verification pipeline (open locally).
- **Agent Skills** — [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) · [`introspection-import-traces`](.agents/skills/introspection-import-traces/SKILL.md) · [`introspection-health`](.agents/skills/introspection-health/SKILL.md) · [`introspection-study`](.agents/skills/introspection-study/SKILL.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md)
- **[Security Policy](SECURITY.md)** — Private vulnerability reporting and security scope.
