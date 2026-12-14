# Producer onboarding workflow

Assess an unknown or candidate producer (such as `opencode`) from first sight to a decision (register or keep as candidate), and watch registered harnesses for schema drift after upgrades.

```text
identify ─▶ explore ─▶ assess ─▶ decide ─▶ add (or keep candidate) ─▶ configure ─▶ validate ─▶ watch
discover    profile    counts    impact    code change               harness/     doctor      fingerprint
                                                                     relay        (--live)    doctor --drift
```

**Privacy rule:** `producers` commands query names and counts only, never values. Keep any custom SQL query strictly the same: read-only, with `SETTINGS max_execution_time`, never printing attribute values, prompts, commands, SQL text, or secrets. (SigNoz span timestamps are `DateTime64`; log timestamps are epoch nanoseconds.)

## Identify

Run `agent-introspection producers discover [--days N]` (default `7d`) and confirm which service is the producer.

- Rows listed as `(empty)` lack `OTEL_SERVICE_NAME` and cannot be selected until configured.
- If absent, configure OTLP export toward `[signoz] otlp_endpoint` with a stable `service.name` (back up and diff first), run a short session, and rediscover.

## Explore

Run `agent-introspection producers profile <service> [--days N] [--write PATH]` (use `--days 1` for high-volume producers; `--write` writes a draft TOML outside `harness_profiles/`).

- Record every flagged `content_keys` entry — no projection may store their values.
- Treat `capabilities.guesses` as leads, not proof; hint patterns can false-match.
- For noisy producers sending internal plumbing spans or SQL text, collector-side filtering (e.g., `.agents/skills/introspection-onboarding/scripts/signoz/otel-collector-opencode-filter.yaml`) modifies SigNoz and is always the user's decision (see [SigNoz scripts README](../scripts/signoz/README.md#applying-the-filter)).

## Assess

1. Verify each capability guess using count-only queries (e.g., session key overlap between usage and tool rows).
2. Set each capability's `status` (`native`, `hook`, `hook_available`, `missing`, `not_applicable`, `unverified`), `evidence`, `route` (once wired), and `lacks` / `not_applicable` as needed. A claim takes its weakest part.
3. Fill non-telemetry metadata from the producer's docs/CLI (`binary`, `version_args`, `verified_versions`, `[[config_file]]`, `[[setting]]`, `exporter`, documented hooks).

## Decide

Run `agent-introspection harness impact <profile-key|service|draft-file>` and show the `hidden` signals list. Parity is strict: enabling a producer hides every signal it cannot reach today (including `hook_available` and `unverified`).

The user chooses to:

- **close gaps first**, then register;
- **register now**, accepting hidden signals on machines that enable it; or
- **keep as candidate**: check in `src/agent_introspection/host/harness_profiles/<key>.toml` with `status = "candidate"` and `registry_keys = []`.

## Register (code change)

Follow `AGENTS.md` (update `signal_support.toml`, harness profile, telemetry capture/normalizers, ClickHouse loaders/views, and regenerate derived artifacts), then run the [harness configuration workflow](harness-configuration-workflow.md) and [validation workflow](validation-workflow.md).

## Watch

- **Save baseline:** after onboarding or verifying an upgrade, run `agent-introspection producers fingerprint --save [service ...]`.
- **Detect drift:** run `agent-introspection doctor --drift` and investigate any `drifted` or `unregistered` service.
- **Handle renames:** a boundary route going quiet while a similarly named attribute appears is a rename — update registry/SQL/profile (`verified_versions`) per `AGENTS.md` and re-save the fingerprint.

## Done when

- The producer is registered, configured, and validated (or recorded as a candidate with the user's decision), and every enabled harness has a saved fingerprint.
