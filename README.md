# Agent Introspection

**Read how your coding agents use models and work across Claude Code, Codex, omp, and
Antigravity CLI from one CLI, and pinpoint where they fail, leak data, or lose time.**

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg?style=flat-square)
![Python](https://img.shields.io/badge/python-3.12%2B-blue.svg?style=flat-square)
![Dashboard](https://img.shields.io/badge/dashboard-bun%20%2B%20react-lightgrey.svg?style=flat-square)
![Primary CLI](https://img.shields.io/badge/cli-agent--introspection-orange.svg?style=flat-square)
![Platform](https://img.shields.io/badge/platform-local%20self--hosted%20SigNoz-purple.svg?style=flat-square)

Everything runs locally: your agents send telemetry to a self-hosted SigNoz, and Agent
Introspection turns it into sanitized Facts v2 snapshots and long-horizon daily anchor
rollups with fail-closed egress redaction. Use `agent-introspection dashboard` to query
any dashboard view as JSON, `agent-introspection diagnose` for longitudinal theme packets
(`TH-01`–`TH-13`), drift analysis, and session inspections, or open the interactive
10-view dashboard.

## Quick Install

Prerequisites: macOS or Linux, Python 3.12+ with [`uv`](https://docs.astral.sh/uv/),
[Bun](https://bun.sh) (plus Node 18+ or Bun for `telemetry/` relay & gateway), and
`~/.local/bin` on your `PATH` (`uv tool update-shell` adds it). An existing self-hosted
SigNoz is optional; the onboarding skill can install one (needs Docker with Compose
2.24.4+).

```bash
git clone https://github.com/adam-jackson-cf/agent-introspection.git
cd agent-introspection
uv tool install --force --reinstall .   # rerun after every update, then setup
agent-introspection signoz detect       # find the SigNoz on this machine
agent-introspection setup --dry-run     # preview every step
agent-introspection setup               # config, facts, harnesses, sync, dashboard, doctor
```

Pass `--clickhouse-url` / `--otlp-endpoint` for non-default local SigNoz ports, repeatable
`--harness` to opt into `oh-my-pi` or `antigravity-cli` alongside the default `claude-code`
and `codex`, and `--dashboard-port` to change the default `http://127.0.0.1:4173`. Run
`agent-introspection setup --help` for every option; every step is idempotent, backs up
modified files, and prints next steps (such as restarting running agent sessions).

## Quick Start

Open the repository in Claude Code or Codex and ask:

> Use the introspection-onboarding skill to set up Agent Introspection on this machine.

The [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) skill
finds or installs SigNoz, confirms your choices (harnesses, prompt export, TypeSafe AI
label key, optional telemetry `relay`/`gateway`), previews `setup --dry-run`, and runs `setup` after
you confirm. If anything looks wrong, run `agent-introspection doctor` and follow the
`fix` on each `fail` or `warn`.

## Architecture

Agent Introspection collects comparable signals across every enabled harness so you can
inspect reliability, verification, context efficiency, token economics, and session safety.

```text
harnesses ──OTLP / hooks──> [relay.mjs + optional :4319 scrubber proxy]
(Claude Code, Codex,                        │
 omp, Antigravity CLI)                      ▼
                             [optional gateway.mjs :4320 ACL]
                                            │
                                            ▼
                             SigNoz (local ClickHouse)
                                  │  (ClickHouse refreshable MVs + facts sync)
                                  ▼
                             facts store (Facts v2 snapshots & rollups)
                                  ├──> 10-view dashboard (+ Coverage, Glossary, Session)
                                  └──> CLI JSON (dashboard / diagnose / probe)
```

- `src/agent_introspection/`: tiered Python package (`foundation/`, `facts/`,
  `diagnosis/`, `host/`, `cli/`): the `agent-introspection` CLI (`setup`, `doctor`,
  `facts`, `diagnose`, `dashboard`, `harness`, `producers`, `probe`, `relay`, `gateway`),
  ClickHouse Facts v2 views/rollups and signal registry (`facts/sql/`), Diagnosis v2 theme
  extractors (`diagnosis/`), fail-closed egress sanitization (`foundation/egress.py`,
  `foundation/redact.py`), and producer profiles (`host/harness_profiles/`).
- `telemetry/`: zero-dependency TypeScript/JS telemetry runtime (`protocol/`, `relay/`,
  `gateway/`, `build.ts`) producing `relay.mjs` (local hook capture, bounded disk spool,
  and loopback `:4319` OTLP scrubber proxy) and `gateway.mjs` (central ACL on `:4320` with
  Bearer `--auth-token-file` auth, `/v1/events`, and `agent-introspection/1` canonical
  event emission into `introspection.canonical_events`).
- `dashboard/`: Bun + React 10-view Lab Notebook dashboard (`Overview`, `Verification`,
  `Instruction`, `Tools`, `Models`, `Context`, `Friction`, `Cost`, `Safety`, `Pipeline`,
  plus `Coverage grid`, `Glossary`, and `Session` drill-downs) with fail-closed egress
  scrubbing.
- `.agents/skills/`: agent workflows for
  [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md),
  [`introspection-health`](.agents/skills/introspection-health/SKILL.md), and
  [`test-guidance`](.agents/skills/test-guidance/SKILL.md).

## Core Concepts

- **Producer / harness**: a producer is anything sending OTLP to SigNoz; a harness is a
  registered producer the dashboard supports (`claude-code`, `codex`, `oh-my-pi`,
  `antigravity-cli`; `opencode` is a candidate profile).
- **Facts store**: the `introspection` database in SigNoz's ClickHouse (populated by
  refreshable MVs installed via `facts install`/`backfill`, while `facts sync` drains
  spools and runs prompt labelling). Stores sanitized telemetry only — never raw prompts,
  commands, arguments, or output text.
- **Signal & capability**: each dashboard measure is declared once in
  [`signal_support.toml`](src/agent_introspection/facts/sql/signal_support.toml) alongside
  the capabilities it requires and how each harness profile reaches it.
- **Parity rule**: a signal is shown only if every enabled harness reaches it.
- **Activity hooks & telemetry relay**: `relay.mjs` records lifecycle events a harness's
  native OTLP misses with atomic disk spooling; `relay install` + `gateway install` add
  client-side OTLP scrubbing (`:4319`) and authenticated multi-machine ingestion (`:4320`).
- **Prompt labels (Jev v2)**: per-prompt structured judgments via TypeSafe AI
  (`jev-1.14.0`, `[labels] typesafe_key_command`); only structured labels are stored.
- **Project bucket & activity category**: canonical workspace key and nine-tier bucket
  classes grouped into activity categories (`code_generation`, `prose_generation`,
  `sandbox_automation`) separating clean interactive work from automated traffic.
- **Diagnosis v2 (`diagnose`)**: longitudinal `TH-01`–`TH-13` theme packets (including
  `TH-13` Session Safety & Data Exposure) comparing recent 14-day windows against prior
  42-day baselines, plus `diagnose drift` and `probe` micro-canaries.

## Go Deeper

- `agent-introspection --help` (and `--help` on any subcommand): full command reference.
- [tests/sandbox/README.md](tests/sandbox/README.md): disposable Docker install sandbox.

## Contributing

1. Activate [mise](https://mise.jdx.dev) (`mise trust && mise install`) for the pinned
   `bun` version, then run `bash checks/install.sh` once to prepare locked dependencies
   and install the staged-only commit hook.
2. Run `bash checks/run.sh --tier ci` for full static, T1, and T2 checks (see
   [test guidance](.agents/skills/test-guidance/SKILL.md)), `bash checks/fix.sh` for
   autofixes, and `bun telemetry/build.ts` after editing `telemetry/`.
   Docker is needed for the deferred `lever` and `install` modes.
