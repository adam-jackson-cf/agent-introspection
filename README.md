# Agent Introspection

> **Find where your AI coding agents cause friction, waste tokens, break rules, or leak secrets — and fix the root causes.**

[![Release](https://img.shields.io/github/v/release/adam-jackson-cf/agent-introspection?style=flat-square&label=release&color=16795f)](https://github.com/adam-jackson-cf/agent-introspection/releases/latest)
![Runtime](https://img.shields.io/badge/node.js-%E2%89%A518%20zero--dep-334155?style=flat-square)
![Platform](https://img.shields.io/badge/self--hosted-SigNoz%20%2B%20ClickHouse-475569?style=flat-square)

[How It Works](#how-it-works) · [Getting Started](#getting-started) · [Dependencies](#dependencies-by-setup) · [Reference](#reference--advanced-setup) · [Go Deeper](#go-deeper)

Agent Introspection collects telemetry from **Claude Code**, **Codex**, **Oh-My-Pi**, and **Antigravity CLI** into self-hosted ClickHouse (via SigNoz). Humans explore trends in a web dashboard; coding agents diagnose failures through a JSON CLI.

## How It Works

```mermaid
flowchart LR
    A("`**Coding Agents**
    Claude Code · Codex
    Oh-My-Pi · Antigravity`") --> B("`**Local Collector**
    Scrubs secrets
    Buffers offline`")
    B --> C[("`**SigNoz + ClickHouse**
    Normalized history`")]
    C --> D("`**Web Dashboard**
    Trends for humans`")
    C --> E("`**JSON CLI**
    Diagnostics for agents`")
```

- **Fair comparisons** — Normalizes enabled agents into one schema and hides metrics not all of them report.
- **Private by default** — Scrubs code edits, tool outputs, and secrets before storage; raw prompts stay off.
- **Root causes, not counts** — Surfaces friction, rework, rule drift, context bloat, and leaks against your baseline.
- **Local or team-wide** — Runs on one machine, or collects from laptops (`Node.js ≥18`) into a shared host.

## Getting Started

Requires **macOS or Linux** and **Node.js ≥18**. Setup is **agent-guided**: install the zero-dependency CLI and let your coding agent handle onboarding.

### 1. Install the package and skills

```bash
RELEASE="https://github.com/adam-jackson-cf/agent-introspection/releases/latest/download"
npm install -g "$RELEASE/adam-jackson-cf-agent-introspection-0.1.0.tgz"
agent-introspection skills install
```

_Using GitHub Packages, an offline tarball, manual CLI setup, or a git checkout? See [Manual CLI, Package Mirrors & Source Installs](#manual-cli-package-mirrors--source-installs)._

### 2. Ask your coding agent to onboard this machine

```text
Use the introspection-onboarding skill to set up Agent Introspection on this machine.
```

The skill checks for existing SigNoz and agents, confirms your choices, previews changes with `--dry-run`, configures the database and dashboard, and verifies with `agent-introspection doctor`.

### 3. Restart agents and open the dashboard

Restart running agent sessions, then open **`http://127.0.0.1:4173`**.

## Dependencies by Setup

| Setup                        | Required                                                   | Not Required              |
| ---------------------------- | ---------------------------------------------------------- | ------------------------- |
| **Single machine**           | Node.js ≥18 _(Docker/Podman only to install local SigNoz)_ | Bun, git clone            |
| **From source**              | Node.js ≥18, [Bun](https://bun.sh)                         | —                         |
| **Fleet laptop**             | Node.js ≥18 (`relay.mjs`)                                  | npm, Bun, Docker, git     |
| **Central host**             | Docker or Podman Compose, SigNoz & ClickHouse              | Bun, git clone            |
| **Gateway VM**               | Node.js ≥18 (`gateway.mjs`)                                | npm, Bun, Docker          |
| **Prompt labeling** (opt-in) | TypeSafe AI API key (analytics host only)                  | Keys on developer laptops |

## Reference & Advanced Setup

### What It Analyzes

Deterministic SQL, git, and session analysis compared against your prior baseline across **13 diagnostic themes**:

- **Friction & handoff** — Interrupts, permission denials, abandoned sessions, and rapid restarts.
- **Verification & guardrails** — Local test/lint catch rates vs. CI failures, `--no-verify` bypasses, slow hooks, and rule drift.
- **Codebase & delivery** — Telemetry joined with git churn, complexity, and PR/CI outcomes (metadata only, no source code).
- **Models, context & spend** — Cost drivers, cache efficiency, subagent overhead, and post-update regressions.
- **Session safety** — Separates real credential leaks from harmless test fixtures.

_All 13 themes: verification, rules & instructions, tooling & MCP, models & agents, context & caching, multi-agent topology, codebase health, friction & handoff, cost & spend, guardrails & hooks, env & sandbox, telemetry integrity, and session safety._

### Manual CLI, Package Mirrors & Source Installs

**Manual CLI setup** _(need local SigNoz first? Run `bash ~/.agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`)_:

```bash
agent-introspection signoz detect    # locate local SigNoz
agent-introspection setup --dry-run  # preview changes before writing
agent-introspection setup            # configure database, agents, sync, and dashboard
agent-introspection doctor           # verify end-to-end health
```

Idempotent and safe to re-run (enables Claude Code + Codex by default; repeat `--harness` to customize). Pass `--copy` to `skills install` if symlinks are blocked, or `skills remove` to uninstall them.

**Enterprise registries & offline installs** (`"dependencies": {}`):

```bash
# GitHub Packages (or internal Artifactory / Nexus mirror)
npm install -g @adam-jackson-cf/agent-introspection --registry=https://npm.pkg.github.com

# Offline tarball verified against SHA256SUMS
sha256sum -c SHA256SUMS && npm install -g ./adam-jackson-cf-agent-introspection-0.1.0.tgz
```

**Build from source** (requires [Bun](https://bun.sh)):

```bash
git clone https://github.com/adam-jackson-cf/agent-introspection.git
cd agent-introspection
bun telemetry/build.ts && bun packages/cli/build.ts
mkdir -p ~/.local/bin && ln -sf "$PWD/dist/agent-introspection.mjs" ~/.local/bin/agent-introspection
```

### Team & Enterprise Deployment

Run one central host from the non-root `node:22-alpine` OCI image (`ghcr.io/adam-jackson-cf/agent-introspection`) and enroll laptops with Node.js ≥18 and `relay.mjs`. See [`deploy/README.md`](deploy/README.md) for registry mirrors, mTLS, corporate CAs, and standalone gateway VMs.

1. **Central host** _(expose `127.0.0.1:4320` behind TLS / reverse proxy; keep SigNoz and ClickHouse private)_:

   ```bash
   export OTLP_UPSTREAM="http://signoz.example.internal:4318"
   export CLICKHOUSE_URL="https://clickhouse.example.internal:8443"
   export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
   docker compose -f deploy/compose.yaml up -d
   ```

2. **Developer laptops** _(verify `relay.mjs` against `relay.mjs.sha256`, preview, then re-run without `--dry-run`)_:

   ```bash
   AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="$TOKEN" \
     node relay.mjs install --mode gateway --endpoint "https://gateway.example.internal" \
       --proxy --save-auth-token --dry-run
   ```

   Restart agent sessions and verify with `node ~/.local/lib/agent-introspection/relay.mjs doctor`.

### Optional: Prompt Labeling

Raw prompts stay off by default with zero external API calls. To classify _why_ users correct agents via TypeSafe AI's Jev API, enable `--prompt-export` and configure a secret-manager command on the analytics host:

```bash
agent-introspection setup \
  --prompt-export \
  --typesafe-key-command 'security find-generic-password -s typesafe -w'
```

Prompts are scrubbed before leaving the host; only structured labels are stored in ClickHouse.

### Common CLI Commands

| Command                                       | Purpose                                    |
| --------------------------------------------- | ------------------------------------------ |
| `agent-introspection doctor`                  | Verify database, agents, and services      |
| `agent-introspection skills status`           | Check bundled skill installation           |
| `agent-introspection facts import --discover` | Import existing local harness trace files  |
| `agent-introspection diagnose summary`        | 30-day summary and trend comparison (JSON) |
| `agent-introspection diagnose themes`         | Diagnostic packets across 13 themes (JSON) |
| `agent-introspection dashboard views`         | List available dashboard views (JSON)      |
| `agent-introspection --help`                  | Full CLI reference                         |

### Contributing & Local Development

- Pin Bun: `mise trust && mise install` ([mise](https://mise.jdx.dev))
- Install deps & commit hook: `bash checks/install.sh`
- Run CI checks: `bash checks/run.sh --tier ci`
- Build release artifacts: `bun scripts/build-release.ts`
- Guides: [`AGENTS.md`](AGENTS.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md) · [`specs/README.md`](specs/README.md) · [`tests/sandbox/README.md`](tests/sandbox/README.md)

## Go Deeper

- **[Deployment Guide](deploy/README.md)** — OCI image, Compose stack, standalone gateway VMs, and fleet rollout.
- **[Architecture & Dev Pipeline](docs/architecture.html)** — Interactive topology, privacy guardrails, and verification pipeline _(open locally)_.
- **Agent Skills** — [`onboarding`](.agents/skills/introspection-onboarding/SKILL.md) · [`import-traces`](.agents/skills/introspection-import-traces/SKILL.md) · [`health`](.agents/skills/introspection-health/SKILL.md) · [`study`](.agents/skills/introspection-study/SKILL.md) · [`test-guidance`](.agents/skills/test-guidance/SKILL.md)
- **[Security Policy](SECURITY.md)** — Private vulnerability reporting and security scope.
