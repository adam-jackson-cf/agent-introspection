# Agent Introspection

**Observe → Improve: find where your coding agents fail, lose time, burn tokens, or expose data.**

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg?style=flat-square)
![Python](https://img.shields.io/badge/python-3.12%2B-blue.svg?style=flat-square)
![Dashboard](https://img.shields.io/badge/dashboard-bun%20%2B%20react-lightgrey.svg?style=flat-square)
![CLI](https://img.shields.io/badge/cli-agent--introspection-orange.svg?style=flat-square)
![Platform](https://img.shields.io/badge/platform-local%20%7C%20enterprise%20SigNoz-purple.svg?style=flat-square)

Collects OpenTelemetry (OTLP) and lifecycle hooks from Claude Code, Codex, Oh-My-Pi, and Antigravity CLI into a sanitized ClickHouse database via self-hosted SigNoz. Humans zoom out in a 10-view web dashboard; coding agents zoom in using the same data over a JSON CLI.

## How It Works

```text
Coding Agents (OTLP & hooks)
  └──> Local Relay (relay.mjs: hooks, offline buffer, optional OTLP scrub proxy)
         └──> Telemetry Gateway (optional locally: auth + shared schema)
                └──> SigNoz → ClickHouse (sanitized fact store)
                       ├──> 10-view Web Dashboard (humans zoom out)
                       └──> JSON CLI (agents zoom in · 13 themes)
```

- **Local or shared host**: runs on a single machine (Telemetry Gateway optional) or across multiple machines forwarding to one shared host (`gateway` + `relay`).
- **Never ships raw code or secrets**: strips file edits, tool outputs, credentials, and non-opted-in prompts on the laptop for hooks (and for native OTLP when `--proxy` is enabled), scrubs before facts storage, and blocks any dashboard or CLI response if a secret pattern survives.
- **Never slows down agents**: hooks never block agent actions and buffer events locally when offline via `relay.mjs` (one dependency-free Node.js ≥18 file).
- **Comparable across agents**: normalizes each agent's telemetry into one shared model and hides metrics that not every enabled agent reports.
- **Deterministic trends first**: compares recent 14-day windows against prior 42-day baselines in long-term ClickHouse tables — SQL and local error clustering by default; optional prompt labeling (via TypeSafe AI's external API) and LLM synthesis only when opted in.

Covers 13 themes beyond model metrics:

- **Execution & quality**: verification, rules & instructions, tooling & MCP, models & agents, context & caching, multi-agent topology, codebase health.
- **Workflow, cost & trust**: friction & handoff, cost & spend, guardrails & hooks, env & sandbox, telemetry integrity, session safety.

## Quick Install

Prerequisites (macOS or Linux):

- **CLI install (host or client)**: Python 3.12+, [`uv`](https://docs.astral.sh/uv/) `0.13.7` (pinned in `pyproject.toml`, with `~/.local/bin` on `PATH` via `uv tool update-shell`), and Node.js ≥18 or [Bun](https://bun.sh) for `relay.mjs`. Client machines deploying the standalone `relay.mjs` bundle need only Node.js ≥18.
- **Analytics host** (your own machine for a local setup): [Bun](https://bun.sh) for the web dashboard, plus Docker Compose 2.24.4+ if installing a new SigNoz.

```bash
git clone https://github.com/adam-jackson-cf/agent-introspection.git
cd agent-introspection
uv tool install --force --reinstall .  # rerun after updates
```

## Quick Start

**Guided setup (recommended — local or shared host):** open this repo in Claude Code or Codex and ask:

> Use the introspection-onboarding skill to set up Agent Introspection on this machine.

The [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) skill handles both setups: a **single-machine local install** (finds or installs SigNoz, configures your agents, and starts the dashboard) or a **client machine** forwarding telemetry to a shared host.

**Manual local setup** (run from the cloned repo root, or pass `--repo <path>`, with a local self-hosted SigNoz already running — if none exists, install one via `.agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`):

```bash
agent-introspection signoz detect      # locate local SigNoz
agent-introspection setup --dry-run    # preview changes before writing anything
agent-introspection setup              # configure agents, start dashboard, verify
```

- Safe to re-run: backs up any agent config files it edits, and enables Claude Code and Codex by default.
- Passing `--harness` **replaces** the default list, so repeat every agent you want (e.g., `--harness claude-code --harness codex --harness oh-my-pi`). Antigravity CLI requires `agent-introspection relay install --harness agy` before enabling `--harness antigravity-cli`.
- Override endpoints or port with `--clickhouse-url <url>`, `--otlp-endpoint <url>`, or `--dashboard-port <port>` (`agent-introspection setup --help`).
- Forwarding from a client machine to a shared host instead: follow [`additional-machines-workflow.md`](.agents/skills/introspection-onboarding/references/additional-machines-workflow.md).

Restart any running agent sessions so new telemetry settings take effect, then verify:

```bash
agent-introspection doctor            # host checks (client: `agent-introspection relay doctor`)
agent-introspection diagnose summary  # 30d summary + 14d vs 42d trends (JSON)
agent-introspection diagnose themes   # 13 theme diagnostic packets (JSON)
agent-introspection dashboard views   # list running dashboard views (JSON)
```

Web dashboard (on the analytics host): `http://127.0.0.1:4173`.

## Go Deeper

- **[Solution Architecture](docs/architecture.html)** — interactive overview, local vs. enterprise topologies, pipeline stages, and guardrails (open locally in a browser).
- **CLI reference** — `agent-introspection --help` (and `<subcommand> --help`).
- **Agent skills**:
  - [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) — local setup, agent configuration, and forwarding from extra machines.
  - [`introspection-health`](.agents/skills/introspection-health/SKILL.md) — pipeline health checks and verification.
  - [`test-guidance`](.agents/skills/test-guidance/SKILL.md) — test tiers, isolation rules, and quality gates.
- **Contributing & testing**:
  - Dev setup & checks: pin Bun with [mise](https://mise.jdx.dev) (`mise trust && mise install`), install dependencies & commit hooks (`bash checks/install.sh`), and run CI checks (`bash checks/run.sh --tier ci`).
  - Repo conventions: [`AGENTS.md`](AGENTS.md).
  - Disposable Docker install sandbox: [`tests/sandbox/README.md`](tests/sandbox/README.md).
