# Agent Introspection

**See where your AI coding agents cause friction and user frustration, lose time, burn tokens, break rules, or expose data — and fix the root causes.**

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg?style=flat-square)
![Producers](https://img.shields.io/badge/producers-node.js%2018%2B%20zero--dep-green.svg?style=flat-square)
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

## Quick Start (Single Machine)

**Prerequisites:** macOS or Linux, Node.js ≥18, and [Bun](https://bun.sh) to build from source (plus Docker or Podman Compose if installing SigNoz locally).

1. **Build & install the CLI:**

   ```bash
   git clone https://github.com/adam-jackson-cf/agent-introspection.git
   cd agent-introspection
   bun telemetry/build.ts && bun packages/cli/build.ts
   # Optional: symlink onto PATH so `agent-introspection` runs directly (Node.js ≥18 zero-dep bundle)
   mkdir -p ~/.local/bin && ln -sf "$PWD/dist/agent-introspection.mjs" ~/.local/bin/agent-introspection
   ```

   Or invoke directly without symlinking via `node dist/agent-introspection.mjs`.

2. **Run setup** — ask Claude Code or Codex in the repo:

   > Use the introspection-onboarding skill to set up Agent Introspection on this machine.

   Or run the CLI directly (need SigNoz first? Run `bash .agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`):

   ```bash
   agent-introspection signoz detect    # locate local SigNoz
   agent-introspection setup --dry-run  # preview changes before writing
   agent-introspection setup            # configure database, agents, sync, and dashboard
   ```

   Idempotent and safe to re-run; backs up edited files and enables Claude Code + Codex by default (add `--harness oh-my-pi` or `--harness antigravity-cli` as needed).

3. **Restart running agent sessions** and verify:

   ```bash
   agent-introspection doctor
   ```

   Open the dashboard at `http://127.0.0.1:4173`.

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
<summary>Team / Enterprise Deployment (central host + developer laptops)</summary>

Run one central host and enroll laptops with only Node.js ≥18 (no Bun or npm needed on laptops). Full options in [`deploy/README.md`](deploy/README.md).

1. **Central analytics host** (Docker or Podman Compose):

   ```bash
   export OTLP_UPSTREAM="http://signoz.example.internal:4318"
   export CLICKHOUSE_URL="https://clickhouse.example.internal:8443"
   export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
   export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"

   docker compose -f deploy/compose.yaml up -d
   ```

   Expose the gateway (`127.0.0.1:4320`) behind corporate TLS / reverse proxy or Tailscale Serve; keep SigNoz and ClickHouse private.

2. **Developer laptops (Node.js ≥18 only)**: copy `telemetry/dist/relay.mjs` (verify `relay.mjs.sha256`), preview, then apply:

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
- Guides: [`AGENTS.md`](AGENTS.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md) · [`specs/README.md`](specs/README.md) · [`tests/sandbox/README.md`](tests/sandbox/README.md)

</details>

## Go Deeper

- **[Deployment Guide](deploy/README.md)** — Compose stack, standalone gateway VMs, and laptop rollout.
- **[Architecture & Dev Pipeline](docs/architecture.html)** — Interactive topology, telemetry pipeline, privacy guardrails, and pre-commit-to-merge verification pipeline (open locally).
- **Agent Skills** — [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) · [`introspection-import-traces`](.agents/skills/introspection-import-traces/SKILL.md) · [`introspection-health`](.agents/skills/introspection-health/SKILL.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md)
- **[Security Policy](SECURITY.md)** — Private vulnerability reporting and security scope.
