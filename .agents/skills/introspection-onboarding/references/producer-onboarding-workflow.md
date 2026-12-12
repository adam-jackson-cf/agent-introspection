# Producer onboarding workflow

Assess an unknown or candidate producer (such as `opencode`) from first sight to a decision (register as a harness or keep as a candidate), and watch registered harnesses for schema drift after upgrades.

```text
identify ─▶ explore ─▶ assess ─▶ decide ─▶ add (or keep candidate) ─▶ configure ─▶ validate ─▶ watch
discover    profile    registry   harness   code change               harness/     doctor      fingerprint
                       checks     impact                              edge         (--live)    doctor --drift
```

Capabilities are declared in `src/agent_introspection/facts_sql/signal_support.toml` (`[[capability]]`), and each producer's claims live in `src/agent_introspection/harness_profiles/<key>.toml`.

**Privacy rule:** The `producers` commands query names and counts only, never values. Keep any custom SQL query strictly the same: read-only, with `SETTINGS max_execution_time`, never printing attribute values, prompts, commands, SQL text, or secrets. Note that SigNoz span timestamps are `DateTime64`, while log timestamps are epoch nanoseconds.

## Identify

Run `agent-introspection producers discover [--days N]` (default 7d) and confirm with the user which service is the producer.

- Rows listed as `(empty)` lack `OTEL_SERVICE_NAME` and cannot be selected until configured.
- If the producer is absent, configure its OTLP export toward `[signoz] otlp_endpoint` with a stable `service.name` (back up and diff first), run a short session, and rediscover.

## Explore

Run `agent-introspection producers profile <service> [--days N] [--write PATH]` (use `--days 1` for very high-volume producers; `--write` writes a draft TOML outside `harness_profiles/`).

- Record every flagged `content_keys` entry — no projection may store their values.
- Treat `capabilities.guesses` as leads, not proof: hint patterns can false-match (e.g., `thread.id` matching session identity, or `sandboxed` matching approvals).
- For noisy producers sending plumbing spans or SQL text, collector-side filtering (such as `scripts/signoz/otel-collector-opencode-filter.yaml`) changes SigNoz and is always the user's decision (see [SigNoz scripts README](../scripts/signoz/README.md#applying-the-filter)).

## Assess

1. Verify each capability guess using count-only queries (e.g., how many session keys on usage rows also appear on tool rows).
2. Set each capability's `status` (`native`, `hook`, `hook_available`, `missing`, `not_applicable`, `unverified`), `evidence`, `route` (once wired), and `lacks` (for overly coarse capabilities). A claim takes its weakest part (e.g., `omp`'s `model_outcome` is `hook` because retries come via hook).
3. Fill metadata telemetry cannot show from the producer's docs/types: `binary`, `version_args`, `verified_versions` (check `draft_check.to_complete`), `[[config_file]]` / `[[setting]]`, and any `exporter` or documented hook/plugin events (`hook_available`).

## Decide

Run `agent-introspection harness impact <profile-key|service|draft-file>` and show the user the `hidden` signals list. Parity is strict: enabling a producer hides every signal it cannot reach today (including `hook_available` and `unverified`).

The user decides whether to:

- **close gaps first**, then register;
- **register now**, accepting the hidden signals on machines that enable it; or
- **keep as a candidate**: check in `src/agent_introspection/harness_profiles/<key>.toml` with `status = "candidate"` and `registry_keys = []`.

## Close gaps & register (code change)

- Add a hook/plugin adapter (`src/agent_introspection/hook_runtime/` + `hook_install.py` + `hooks.py`, and/or `edge/src/adapters/` + `ingest/src/adapters.ts`) or `exporter` profile to turn `hook_available` into `hook`/`native`.
- Move the producer into `[harnesses]` in `signal_support.toml`, set `status = "registered"` in its profile, add ClickHouse view/loader branches (`select_spans.sql`, `select_logs.sql`, `003_views.sql`, `005_diagnostics.sql`, `canonical_events` if applicable), then run `uv run python checks/render_harnesses.py` (and `bun checks/build_edge.ts` if edge/ingest changed).
- Follow the [harness configuration workflow](harness-configuration-workflow.md) and [validation workflow](validation-workflow.md).

## Watch

- **Save baseline:** after onboarding or verifying a harness upgrade, run `agent-introspection producers fingerprint --save [service ...]`.
- **Detect drift:** run `agent-introspection doctor --drift`. Investigate any `drifted` or `unregistered` service (such as a new surface with its own `service.name`).
- **Handle renames:** a route going quiet while a similarly named attribute appears is a rename — update `signal_support.toml`, the affected SQL files, `harness_profiles/*.toml` (`verified_versions`), run `uv run python checks/render_harnesses.py`, and re-save the fingerprint.

## Done when

- The producer is registered, configured, and validated (or recorded as a candidate with the user's decision), and each enabled harness has a saved fingerprint.
