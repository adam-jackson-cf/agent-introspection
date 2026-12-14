# Agent Introspection

**Observe → Improve: find where your coding agents fail, lose time, burn tokens, or expose data.**

![Version](https://img.shields.io/badge/version-0.1.0-blue.svg?style=flat-square)
![Runtime](https://img.shields.io/badge/producers-node.js%2018%2B%20zero--dep-green.svg?style=flat-square)
![Dashboard](https://img.shields.io/badge/dashboard-node.js%20%2B%20react-lightgrey.svg?style=flat-square)
![CLI](https://img.shields.io/badge/cli-agent--introspection-orange.svg?style=flat-square)
![Platform](https://img.shields.io/badge/platform-local%20%7C%20enterprise%20SigNoz-purple.svg?style=flat-square)

Collects OpenTelemetry (OTLP) and lifecycle hooks from Claude Code, Codex, Oh-My-Pi, and Antigravity CLI into a sanitized ClickHouse database via self-hosted SigNoz. Humans zoom out in a 10-view web dashboard; coding agents zoom in using the same data over a JSON CLI.

## How It Works

```text
Coding Agents (OTLP & hooks)
  └──> Local Relay (relay.mjs: single zero-dep Node.js ≥18 file — hooks, offline buffer, OTLP scrub proxy)
         └──> Telemetry Gateway (gateway.mjs: Bearer auth, normalization, canonical schema)
                └──> SigNoz → ClickHouse (sanitized fact store)
                       ├──> 10-view Web Dashboard (Node.js ≥18 · humans zoom out)
                       └──> JSON CLI (agents zoom in · 13 themes + multi-source diagnostics)
```

Runs on a single workstation or across a fleet of developer laptops, normalizes every agent into one comparable schema (hiding metrics not every enabled agent reports), and never blocks agent actions.

## Beyond Standard Observability

Token counts, latency, and error rates rarely explain _why_ agent sessions stall or produce rework. Agent Introspection layers **13 analysis themes** and a **multi-source diagnostic stage** on top of sanitized telemetry, strictly deterministic-first (`SQL / AST / git` → local NLP error clustering → optional Jev classification → LLM synthesis only over redacted tables):

- **User interaction, friction & handoff**: tracks interrupts, permission denials, silent walk-aways, and `<60m` session-reboot "do-overs". With optional Jev prompt labeling enabled, separates friction targeting the **assistant** vs. **environment/tooling** vs. **external/user**, alongside correction kinds (`ignored_instruction`, `missed_context`, `passive_punt`, `wrong_scope`) and handoff intent.
- **Verification, rules & guardrails ROI**: correlates edit-time test/lint runs against pre-commit and CI escapes, `--no-verify` bypasses, hook latency/cancellation cliffs, instruction/skill bloat, and post-compaction forgetting.
- **Multi-source diagnostics (`diagnose extract` / `diagnose themes`)**: joins ClickHouse telemetry with local repo AST complexity/coupling metrics, git co-change and `24h`/`7d`/`30d` forward fault linkage, GitHub PR/CI metadata, local session transcripts, and guardrail audit logs (metadata-only; never stores raw code or prose).
- **Longitudinal trajectory & drift**: evaluates every theme on `14d` vs. prior `42d` baselines to separate live regressions from resolved spikes, aligns step-changes with model/harness/hook/gate changes, and monitors model drift (`PCA Q + MEWMA`, CUSUM).
- **Session safety & data exposure**: separates real credential compromises from test-fixture warnings and PII across sessions, projects, and tools.

All 13 themes: verification, rules & instructions, tooling & MCP, models & agents, context & caching, multi-agent topology, codebase health, friction & handoff, cost & spend, guardrails & hooks, env & sandbox, telemetry integrity, and session safety.

## Designed for Enterprise Operation

- **Auditable, zero-dependency producer footprint**: developer laptops need only **Node.js ≥18** and one SHA-256-verified file (`relay.mjs`) — no Python, `uv`, Bun, npm dependency tree, or repo clone. Supports `--dry-run` and `--no-activate` for MDM staging.
- **Defense-in-depth privacy**: strips code edits, tool outputs, and credentials on the laptop before transmission (hooks and loopback OTLP scrubber proxy with canary self-test), keeps raw prompts off by default, scrubs again before ClickHouse storage, and fails closed on dashboard/CLI egress if any secret pattern survives.
- **Authenticated single ingress & offline resilience**: relays buffer events to local disk when offline and forward outbound over corporate TLS/mTLS + Bearer auth (`0600` file, env var, or secret-manager command) to one central Telemetry Gateway (`gateway.mjs`), keeping SigNoz and ClickHouse private.
- **Standard infrastructure & zero unsolicited external calls**: central host runs via Docker or Podman Compose with your self-hosted SigNoz/ClickHouse (including authenticated remote ClickHouse via `allow_remote_clickhouse`) and a pre-built Node.js dashboard; no external API calls occur unless you explicitly opt in to Jev prompt labeling.

## Install & Setup

Choose the path that matches your environment (macOS or Linux).

### Local Setup (Single Machine)

**Prerequisites:** Python 3.12+, [`uv`](https://docs.astral.sh/uv/), Node.js ≥18 (plus [Bun](https://bun.sh) if building the dashboard from source, and Docker or Podman Compose if installing a new SigNoz).

1. **Install the CLI:**

   ```bash
   git clone https://github.com/adam-jackson-cf/agent-introspection.git
   cd agent-introspection
   uv tool install --force --reinstall .
   ```

2. **Configure everything** — either ask Claude Code or Codex in the cloned repo:

   > Use the introspection-onboarding skill to set up Agent Introspection on this machine.

   Or run manually (if you do not have a local SigNoz yet, install one first via `bash .agents/skills/introspection-onboarding/scripts/signoz/install-signoz.sh --dry-run`):

   ```bash
   agent-introspection signoz detect      # locate local SigNoz
   agent-introspection setup --dry-run    # preview changes before writing anything
   agent-introspection setup              # install facts, configure agents, start dashboard, verify
   ```

   - Safe to re-run: backs up any config file it edits and enables `claude-code` and `codex` by default.
   - Pass repeatable `--harness` flags to choose your agents (`claude-code`, `codex`, `oh-my-pi`, `antigravity-cli`); see `agent-introspection setup --help` for endpoint, port, and `--prompt-export` flags.

3. **Restart running agent sessions** and verify:

   ```bash
   agent-introspection doctor
   agent-introspection diagnose summary
   ```

   Web dashboard: `http://127.0.0.1:4173`.

### Enterprise / Shared Fleet Setup

Deploy one central analytics host, then roll out a single audited `relay.mjs` file to developer laptops.

#### 1. Central Analytics Host

Point at your self-hosted SigNoz collector and ClickHouse HTTP endpoint (local or remote), then start the stack with Docker Compose or Podman Compose (see [`deploy/README.md`](deploy/README.md) for full options and ClickHouse credentials):

```bash
export OTLP_UPSTREAM="http://<signoz-collector>:4318"
export CLICKHOUSE_URL="https://<clickhouse-host>:8443"
export INTROSPECTION_GATEWAY_AUTH_TOKENS="$(openssl rand -hex 24)"
export INTROSPECTION_HARNESSES="claude-code,codex,oh-my-pi,antigravity-cli"

docker compose -f deploy/compose.yaml up -d   # or: podman compose -f deploy/compose.yaml up -d
```

- Runs `gateway.mjs` (`127.0.0.1:4320`), the pre-built Node.js web dashboard (`127.0.0.1:4173`), and one-shot `facts-init` (ClickHouse tables, views, and built-in minute-scheduled refreshers) with no Bun or host Python required.
- Put the Telemetry Gateway behind your corporate TLS terminator, reverse proxy, or Tailscale Serve before exposing it to developer laptops; keep SigNoz `:4318` and ClickHouse `:8123` private.
- Running the Telemetry Gateway natively on a VM instead of containers requires only Node.js ≥18 and `telemetry/dist/gateway.mjs`:

  ```bash
  INTROSPECTION_GATEWAY_AUTH_TOKENS="<token>" \
    node gateway.mjs install --listen 127.0.0.1:4320 --upstream http://127.0.0.1:4318 --service
  ```

#### 2. Developer Laptops / Producer Machines (Node.js ≥18 Only)

Copy `telemetry/dist/relay.mjs` (verify against `telemetry/dist/relay.mjs.sha256`) to each machine via MDM or file transfer, preview with `--dry-run`, then apply:

```bash
AGENT_INTROSPECTION_RELAY_AUTH_TOKEN="<token>" \
  node relay.mjs install \
    --mode gateway \
    --endpoint "https://<gateway-host>" \
    --proxy \
    --save-auth-token \
    --dry-run
```

Re-run without `--dry-run` to install `~/.local/lib/agent-introspection/relay.mjs`, write mode-`0600` `relay.toml` and `relay-auth-token`, wire native OTLP + hooks for all detected harnesses (or pass repeatable `--harness` flags), and start the loopback OTLP scrubber proxy (`127.0.0.1:4319`). Optional flags: `--prompt-export`, `--ca-file`, `--cert-file`, `--key-file`, `--auth-token-env`, `--auth-token-file`, `--no-activate`.

Restart running agent sessions, then verify:

```bash
node ~/.local/lib/agent-introspection/relay.mjs doctor
node ~/.local/lib/agent-introspection/relay.mjs flush --heartbeat
```

### Optional: Prompt Labeling (Jev / TypeSafe AI)

Off by default. Enabling it classifies user prompts into structured labels (`task_type`, `correction_kind`, `sentiment`, `friction_target`, `handoff_intent`, `proactive_gap`, `prompt_specificity`, `rework_severity`) using TypeSafe AI's Jev API (`https://api.typesafe.ai/v1/systemone`, pinned `jev-1.14.0`). Prompts are egress-redacted before leaving the analytics host, and only structured labels are persisted in ClickHouse (`introspection.prompt_labels`).

To opt in, enable both sides:

1. **Producers:** pass `--prompt-export` to `agent-introspection setup`, `agent-introspection harness configure`, or `node relay.mjs install` (prompts stay in SigNoz for its retention; never stored raw in `introspection.*`).
2. **Analytics host:** configure a secret-manager command that prints your TypeSafe AI API key via `--typesafe-key-command` (or `[labels] typesafe_key_command` in `~/.config/agent-introspection/config.toml` — never stored in plaintext), e.g.:

   ```bash
   agent-introspection setup \
     --prompt-export \
     --typesafe-key-command 'security find-generic-password -s typesafe -w'
   ```

   Scheduled `agent-introspection facts sync` (or `agent-introspection facts classify`) runs labeling on the host; producer laptops never hold the API key.

## Verify & Query

```bash
agent-introspection doctor            # full host health check
agent-introspection diagnose summary  # 30d summary + 14d vs 42d trends (JSON)
agent-introspection diagnose themes   # 13 theme diagnostic packets (JSON)
agent-introspection dashboard views   # list running dashboard views (JSON)
```

## Go Deeper

- **[Containerized Host & Enterprise Deploy](deploy/README.md)** — Docker/Podman Compose reference and enterprise configuration.
- **[Solution Architecture](docs/architecture.html)** — interactive overview, local vs. enterprise topologies, pipeline stages, and guardrails (open locally in a browser).
- **CLI reference** — `agent-introspection --help` (and `<subcommand> --help`).
- **Agent skills**:
  - [`introspection-onboarding`](.agents/skills/introspection-onboarding/SKILL.md) — local setup, agent configuration, and fleet forwarding.
  - [`introspection-health`](.agents/skills/introspection-health/SKILL.md) — pipeline health checks and verification.
  - [`test-guidance`](.agents/skills/test-guidance/SKILL.md) — test tiers, isolation rules, and quality gates.
- **Contributing & testing**:
  - Dev setup & checks: pin Bun with [mise](https://mise.jdx.dev) (`mise trust && mise install`), install dependencies & commit hooks (`bash checks/install.sh`), and run CI checks (`bash checks/run.sh --tier ci`).
  - Repo conventions: [`AGENTS.md`](AGENTS.md).
  - Disposable Docker install sandbox: [`tests/sandbox/README.md`](tests/sandbox/README.md).
