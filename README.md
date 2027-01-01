# Agent Introspection

**See where your AI coding agents waste tokens, loop on permissions, break rules, or leak secrets — and fix the root causes.**

[![Release](https://img.shields.io/github/v/release/adam-jackson-cf/agent-introspection?style=flat-square&label=release&color=16795f)](https://github.com/adam-jackson-cf/agent-introspection/releases/latest)
![Runtime](https://img.shields.io/badge/node.js-%E2%89%A518%20zero--dep-334155?style=flat-square)
![Platform](https://img.shields.io/badge/self--hosted-SigNoz%20%2B%20ClickHouse-475569?style=flat-square)

Agent Introspection records session telemetry from **Claude Code**, **Codex**, **Oh-My-Pi**, and **Antigravity CLI** into your own self-hosted ClickHouse database (via SigNoz). It strips source code and secrets before storing anything, then gives humans a web dashboard and coding agents a diagnostic CLI.

## Quick Install

Prerequisites:

- **macOS or Linux** with **Node.js ≥18**
- **Docker or Podman** only if you need to install local SigNoz

Install the zero-dependency CLI package and register its bundled agent skills:

```bash
RELEASE="https://github.com/adam-jackson-cf/agent-introspection/releases/latest/download"
npm install -g "$RELEASE/adam-jackson-cf-agent-introspection-0.2.1.tgz"
agent-introspection skills install
```

_Setting up a shared team server, internal package mirror, offline tarball, manual CLI install, or git clone? See [`deploy/README.md`](deploy/README.md)._

## Quick Start

Ask your coding agent to run the bundled onboarding skill (`.agents/skills/introspection-onboarding/SKILL.md`):

```text
Use the introspection-onboarding skill to set up Agent Introspection on this machine.
```

The skill detects local SigNoz and installed coding agents, previews every change with `--dry-run`, configures ClickHouse tables and the dashboard service, and verifies the pipeline with `agent-introspection doctor`. Restart running agent sessions, then open **`http://127.0.0.1:4173`**.

_Prefer running commands directly? Use `agent-introspection setup` (see [`deploy/README.md`](deploy/README.md#4-alternative-installs))._

## What Agent Introspection Does

Agent Introspection turns raw coding-agent activity into comparable, baseline-checked diagnostics without storing your code or credentials.

- **Consistent view across agents** — Normalizes Claude Code, Codex, Oh-My-Pi, and Antigravity CLI into one schema and hides metrics that not every enabled agent reports.
- **Private by default** — Scrubs secrets, code edits, and tool outputs before storage; raw prompts stay off unless you explicitly opt in.
- **Root causes instead of raw counts** — Compares friction (interrupts, permission denials, restarts), local check/hook pass rates vs. CI, token and model spend, context caching, and secret leaks against your prior baseline.
- **Web dashboard for humans, JSON CLI for agents** — Inspect trends in the browser at `http://127.0.0.1:4173`, or let coding agents query the same facts through `agent-introspection diagnose` and `agent-introspection dashboard`.

### Local vs. Team Deployment

Agent Introspection runs in two shapes:

- **Local (single machine)** — Everything runs on your Mac or Linux machine: your coding agents send telemetry to local SigNoz/ClickHouse, and you open the dashboard at `http://127.0.0.1:4173`. Nothing leaves your machine.
- **Team / enterprise (shared server)** — One shared server runs SigNoz/ClickHouse, the web dashboard, and an authenticated intake gateway (`gateway.mjs`) from Docker/Podman (`ghcr.io/adam-jackson-cf/agent-introspection:0.2.1`) or the release tarball. Each developer's laptop runs only a single zero-dependency forwarder script (`relay.mjs`, Node.js ≥18) that scrubs secrets locally, buffers offline, and forwards sanitized telemetry over HTTPS to that server.

See [`deploy/README.md`](deploy/README.md) for step-by-step team server and developer laptop setup.

## Core Concepts

- **Local forwarder (`relay.mjs`)**: A standalone Node.js script on each developer machine that scrubs secrets, buffers offline, and sends agent telemetry to local SigNoz or a shared team gateway.
- **Intake gateway (`gateway.mjs`)**: The authenticated HTTP service on a shared server that accepts telemetry from developer machines, normalizes agent formats, and forwards to SigNoz.
- **Facts store (`introspection.*`)**: Normalized ClickHouse tables and views that keep long-term diagnostic history beyond SigNoz retention without storing raw source code or secrets.
- **Health checks (`agent-introspection doctor`)**: End-to-end checks verifying ClickHouse, configured coding agents, background sync, backups, and the dashboard.
- **Optional prompt labeling**: Off by default with zero external API calls; when explicitly enabled on the server, scrubs prompts before classifying intent and friction via TypeSafe AI and stores labels only.

## Go Deeper

- [`deploy/README.md`](deploy/README.md) — Shared team server setup (Docker/Podman or native release package), developer laptop enrollment, offline/mirror/source installs, optional prompt labeling, and CLI command reference.
- [`docs/architecture.html`](docs/architecture.html) — Interactive architecture, privacy boundaries, and verification pipeline _(open locally)_.
- [`AGENTS.md`](AGENTS.md) — Contributing, local development with Bun, and quality gates.
- [`SECURITY.md`](SECURITY.md) — Security scope and vulnerability reporting.
- **Agent skills** — [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) · [`introspection-health`](.agents/skills/introspection-health/SKILL.md) · [`introspection-import-traces`](.agents/skills/introspection-import-traces/SKILL.md) · [`introspection-study`](.agents/skills/introspection-study/SKILL.md)
