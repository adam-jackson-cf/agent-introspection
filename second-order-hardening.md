# Second-Order Exposure Hardening Design

Preventing **second-order (re-exposure) amplification** when humans or AI agents investigate telemetry through the Facts store, Dashboard, CLI (`diagnose`), and ClickHouse.

---

## 1. Problem Statement: The Second-Order Exposure Loop

When an agent leaks a secret (API key, bearer token, URI password, PEM key, JWT, or PII) during a normal coding session, that payload enters SigNoz via OTel spans/logs or activity hooks. `agent-introspection` detects the exposure and surfaces it in `Safety` (`TH-13`) and `diagnose`.

**The failure mode:** If an operator then asks an AI agent to investigate that leak using the CLI, Dashboard API, or ClickHouse — and _any_ unredacted fragment survives in the facts, error messages, or linked files — the investigating agent pulls the secret into its own context window, reasons over it, and **re-emits the secret into a brand-new OTel trace, prompt history, and model provider log**:

```text
Original Session (leaks secret)
  -> Raw SigNoz OTel (signoz_logs / signoz_traces — UNREDACTED until TTL)
    -> Facts Loader (select_logs.sql / select_spans.sql / hooks.py)
      -> introspection.* tables & views (safety_events, tool_calls, user_signals)
        -> Read Surfaces (CLI diagnose stdout / --output JSON / Dashboard /api/*)
          -> Investigating Agent Context Window
            -> Agent echoes / investigates further (git show, cat .env, raw SQL)
              -> NEW OTel Trace + LLM Provider Context (SECOND-ORDER EXPOSURE)
```

We must break this loop **deterministically** — relying on code-enforced boundaries, database permissions, and fail-closed egress checks rather than prompt instructions telling an agent "please don't look at or repeat secrets."

---

## 2. Exact Current State & Gap Inventory

### What Already Protects Us Today

- **Primary payload dropping on ingest:**
  - `src/agent_introspection/facts_sql/select_logs.sql` (`L145-L156`) drops `prompt`, `arguments`, `output`, `content`, `body`, `prompt_text`, `response`, `error`, `errorMessage`, `text`, `user.email`, `access`, `refresh`, `access_token`, `refresh_token`, `id_token`, `authorization`, `api_key`, `secret`, and `password` before writing to `introspection.logs`.
  - `src/agent_introspection/facts_sql/select_spans.sql` (`L129-L137`) drops `gen_ai.tool.description`, `user_prompt`, `prompt`, `exception.stacktrace`, `dockerfile`, `context`, `*.tool.call.intent`, and credential attribute keys before writing to `introspection.spans`.
  - Pre-sanitization exposure classification stamps **metadata-only tags** (`x.exposure_kinds`, `x.exposure_surface` in `select_logs.sql`; `exposure_kinds`, `exposure_surface` in `src/agent_introspection/hooks.py`).
- **Diagnostic text scrubbing on ingest:**
  - `x.failure_signature` (`select_logs.sql:186-254`), `status_message` (`select_spans.sql:45-109`), and hook error signatures (`hooks.py`) pass through the shared `SQL_DIAGNOSTIC_REDACTIONS` chain (`src/agent_introspection/redact.py`).

### Six Concrete Exposure Vectors That Must Be Prevented

| Vector                                                                        | Exact Code / Data Path                                                                                                                                     | How a Secret Can Still Leak Today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :---------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V1. Denylist pass-through on `attrs_string` (including `'error.message'`)** | `select_logs.sql:128-156`, `select_spans.sql:112-139`, `003_views.sql:473`                                                                                 | Any OTel attribute key _not_ in the hardcoded `NOT IN (...)` denylist only strips home paths (`~`), **not** secrets. Notably, `select_logs.sql:146-154` drops `'error'`, `'errorMessage'`, and `'err'`, **but does NOT drop or redact `'error.message'`** (which `003_views.sql:473` reads directly). Any new harness/MCP/OTel attribute (`http.url`, `url.full`, `gen_ai.tool.call.arguments`, `mcp.args`, `reason`, `error.message`) persists raw into `introspection.logs.attrs_string` / `spans.attrs_string`. |
| **V2. Unredacted derived & free-text fields**                                 | `003_views.sql` (`safety_events.detail`, `user_signals.detail`), `select_logs.sql:13-48` (`targets`), `command_head`/`command_sub`, `prompt_labels`        | `signal_refusals` (`003_views.sql:2636`) passes `u.detail` (approval/sandbox message text) into `safety_events.detail`; `targets` only strips home paths (not URL query tokens or embedded credentials); `command_sub` or malformed `command_head` fragments can capture inline flags or URLs; Jev `prompt_labels` free-text reasons are not scrubbed on egress.                                                                                                                                                   |
| **V3. Zero read-time egress scrubbing (CLI, files, stderr, HTTP)**            | `src/agent_introspection/cli/app.py:34-39` (`_emit`), `:71-77` (`_fail`), `cli/diagnose.py:22-27` (`_write_output`), `dashboard/server.ts:94-103` (`json`) | Every CLI command (`diagnose themes`, `diagnose session`, `diagnose summary`), `--output` JSON writer, CLI exception message (`_fail`), and Dashboard API endpoint (`/api/view`, `/api/session`, `/api/session/calls`, `/api/session/signals`) serializes database rows directly without a final redaction pass. Any historical pre-fix row or unexpected SQL bug flows straight into stdout/HTTP/agent context.                                                                                                   |
| **V4. Raw SigNoz database escalation**                                        | ClickHouse credentials in `config.toml` / `dashboard/server/clickhouse.ts`                                                                                 | The ClickHouse user used by `diagnose` and the Dashboard (`default` / `readonly=2`) has `SELECT` access to `signoz_logs.*` and `signoz_traces.*`, which hold **unredacted raw OTel payloads** until SigNoz retention expires. An investigating agent with CLI/tunnel access can bypass `introspection.*` and query raw SigNoz tables directly.                                                                                                                                                                     |
| **V5. The "verify it yourself" file/git loop**                                | Missing redacted context on `safety_events` (`003_views.sql:2740-2761`)                                                                                    | Because `safety_events` only returns `(kind, surface, tool_name, command_head, detail)` with no structural context, an investigating agent cannot tell whether `prefixed_key` in `exec_command · git` was a live credential or a unit-test mock. To find out, the agent runs `git show`, `cat`, or inspects `.env` — pulling the live secret into a brand-new traced session.                                                                                                                                      |
| **V6. Error & exception echoing during failures**                             | `cli/app.py:_fail`, ClickHouse exception messages, `dashboard/server/clickhouse.ts:185-189`                                                                | ClickHouse errors, malformed JSON parse errors, or validation exceptions can echo offending input/row fragments into stderr, logs (`hooks.log`), or Dashboard error notices (`shortMessage()`).                                                                                                                                                                                                                                                                                                                    |

---

## 3. Four-Layer Deterministic Hardening Architecture

Every layer below operates independently so that a failure or regression in any single layer is still caught deterministically before sensitive data reaches an agent or user.

### Layer 1: Write-Time Ingest Hardening (Allowlist + Value Scrubbing + Pre-Redacted Snippets)

**Goal:** Ensure zero raw secret bytes ever enter `introspection.*` tables, even when harnesses add new attributes, while preserving enough _redacted_ structural context for triage.

1. **Transition `attrs_string` from denylist-only to allowlist + universal value redaction:**
   - Maintain a canonical allowlist of telemetry metadata keys per harness (derived from the exact keys referenced in `003_views.sql` and `signal_support.toml`, verified by a unit test so no view references an unlisted key).
   - Drop unknown attribute keys by default **and** record their key names (never values) into a lightweight `x.dropped_attr_keys` metadata array so `Pipeline > Sanitization audit` alerts on producer drift without persisting unknown values.
   - For any retained string attribute that can contain variable text (`detail`, `reason`, `targets`, `x.workdir`, `command_head`, `command_sub`, `status_message`, `x.failure_signature`), apply the shared `SQL_DIAGNOSTIC_REDACTIONS` pass on write in `select_logs.sql`, `select_spans.sql`, and `hooks.py`.
2. **Scrub `targets` and `command_*` tokens:**
   - In `select_logs.sql` and `hooks.py`, strip query strings (`?.*`), URL userinfo (`://user:pass@`), and any token matching `SQL_DIAGNOSTIC_REDACTIONS` from `targets` and `command_sub` before persistence.
   - Never persist raw shell arguments in `command_head` or `command_sub`; restrict `command_head` to valid executable tokens (`^[A-Za-z0-9._/+@-]+$`) and strip inline `KEY=VALUE` env assignments before extracting `command_head`/`command_sub`.
3. **Add a pre-redacted structural snippet (`x.exposure_snippet`) to `safety_events`:**
   - To eliminate **V5** (agents reading `.env` or `git show` to verify whether a hit is real or a test fixture), compute a **short, strictly pre-redacted structural context snippet** (max 96 chars) at ingest time _only_ for rows with `exposure_kinds != []`:
     - Extract a narrow window around the first matched exposure (`±24` chars).
     - Run the **full** `SQL_DIAGNOSTIC_REDACTIONS` chain (including opaque high-entropy token redaction `⟦...⟧` and email redaction) over that window.
     - Run a **second verification check** inside SQL/Python: if the post-redaction snippet still matches _any_ pattern in `EXPOSURE_KIND_PATTERNS`, replace the entire snippet with `'[REDACTED_CONTEXT]'` (fail-closed at write time).
   - Example outputs safe for an investigating agent:
     - Genuine leak: `tool_output: "ANTHROPIC_API_KEY=[REDACTED] ..."` or `tool_arguments: "curl -u [REDACTED] https://api.example.com"`
     - False positive / test fixture: `tool_output: "test_fixture_mock_key = [REDACTED] # tests/test_auth.py"`
   - Result: An investigating agent gets enough structural evidence from `diagnose themes --theme TH-13` and `diagnose session` to distinguish real leaks from fixtures **without ever touching `.env`, `git show`, or raw SigNoz**.
4. **Preserve facts-store safety:**
   - Never drop `introspection.spans`, `logs`, `hook_events`, or `prompt_labels`. Apply ingest updates via idempotent view replacement (`facts install`) and targeted backfill/mutation scripts only where historical unredacted values are confirmed by `sanitization_audit`.

---

### Layer 2: Read-Time Fail-Closed Egress Gate (Single Choke Points)

**Goal:** Even if a historical ClickHouse row, a new SQL view, a Jev label, or an exception message contains a secret, **zero raw secret bytes can exit the CLI or Dashboard HTTP API**.

#### A. Python CLI Choke Points (`src/agent_introspection/egress.py` -> `cli/app.py` & `cli/diagnose.py`)

Create a single shared module `src/agent_introspection/egress.py` with:

- `SAFE_EXACT_KEYS`: Keys whose values are strictly structured identifiers/timestamps/numbers and must not be mangled by opaque-token regexes (`session_id`, `root_session_id`, `task_id`, `trace_id`, `span_id`, `log_id`, `turn_id`, `source_id`, `arguments_hash`, `failure_signature_hash`, `status_hash`, `ts`, `start_ts`, `end_ts`, `day`, `date`, `harness`, `project_bucket`, `bucket_class`, `model`, `theme_id`, `command_head`).
  - _Concrete bug already observed today:_ `src/agent_introspection/analysis/themes.py:579` currently runs `redact.redact_egress()` (which includes `_LONG_OPAQUE_TOKEN_RE`) across deterministic table columns without a key allowlist, over-redacting legitimate model names like `gemini-4-hydrogen-tiered-high` and `claude-haiku-4-5-20251001` to `"[REDACTED]"` in `by_model`. Using `SAFE_EXACT_KEYS` fixes this while preserving protection.
  - _Important:_ Even for `SAFE_EXACT_KEYS`, still run the **high-confidence secret detectors** (`prefixed_key`, `pem_key`, `uri_password`, `auth_header`, `jwt`) so a misrouted secret stuffed into a metadata field cannot slip past the allowlist.
- `sanitize_payload(value: Any, *, mode: Literal["strict", "redact_all"] = "strict") -> tuple[Any, EgressAudit]`:
  1. Recursively walks `dict`, `list`, `tuple`, and `str`.
  2. Runs `redact.redact_core_secrets(text, include_emails=False)` on every string (or `include_emails=True` when `--redact-pii` / strict compliance mode is enabled; note that `safety_events` only stores metadata tags like `"email"`, never raw addresses, so emails should also be scrubbed from all free-text fields like `detail`, `failure_signature`, `reason`, `targets`).
  3. **Fail-closed post-serialization canary:** After `json.dumps(sanitized)`, run `redact.detect_exposure_kinds(serialized_json)` (excluding benign JSON key names). If _any_ secret kind (`prefixed_key`, `pem_key`, `uri_password`, `auth_header`, `cli_basic_auth`, `jwt`, `kv_secret`) still matches anywhere in the serialized output:
     - Re-run aggressive redaction over the offending leaf values replacing them with `"[REDACTED_EGRESS]"`.
     - Emit a structured warning to `stderr` (`EgressRedactionWarning: scrubbed N secret match(es) before output`) without printing the matched text.
     - If a second verification pass _still_ detects a secret kind, **fail closed** (raise `EgressSanitizationError` and exit non-zero rather than printing the payload).
- Wire `sanitize_payload` into **all three** Python output choke points:
  1. `src/agent_introspection/cli/app.py:_emit` (every stdout JSON payload and `--log` line).
  2. `src/agent_introspection/cli/app.py:_fail` (every error/exception message before printing to stderr or `log_line`).
  3. `src/agent_introspection/cli/diagnose.py:_write_output` (every `--output` JSON artifact written to disk).

#### B. Dashboard HTTP Server Choke Point (`dashboard/server/egress-redact.ts` -> `dashboard/server.ts`)

- Create `dashboard/server/egress-redact.ts` exporting `sanitizeResponsePayload(body: unknown)` using the exact same secret regexes as `redact.py` (enforced by a cross-language parity test reading `redact.EXPOSURE_KIND_PATTERNS` + `SQL_DIAGNOSTIC_REDACTIONS`, mirroring our existing Python/TS AE-19 parity test).
- Wire `sanitizeResponsePayload` directly inside `json(body, status)` in `dashboard/server.ts` (`L94-L103`) and inside `shortMessage()` in `dashboard/server/clickhouse.ts` (`L218-L221`).
- Every API route (`/api/view`, `/api/session`, `/api/session/calls`, `/api/session/signals`, `/api/facets`, `/api/registry`, plus `503` error payloads) automatically inherits deterministic fail-closed redaction with ~0.5–2 ms overhead on typical JSON payloads.
- Track an in-memory counter (surfaced in `Pipeline > Health checks`) whenever the egress gate catches and scrubs a secret — turning any egress catch into an immediate signal that an upstream ingest rule needs fixing.

---

### Layer 3: ClickHouse RBAC & Read-Path Isolation

**Goal:** Deterministically prevent any user or agent running with `diagnose` or Dashboard credentials from querying raw unredacted SigNoz tables (`signoz_logs.*`, `signoz_traces.*`).

1. **Split ClickHouse roles into two least-privilege principals:**
   - **`introspection_loader` (scheduled background views & `facts install` only):**
     - `SELECT` on `signoz_logs.*`, `signoz_traces.*`.
     - `SELECT`, `INSERT`, `CREATE`, `ALTER`, `SYSTEM REFRESH VIEW` on `introspection.*`.
     - Stored only in the host's root/service config used by `facts install` and background refresh views (with `SQL SECURITY DEFINER` on ClickHouse refreshable MVs so loaders run with loader rights while readers stay unprivileged).
   - **`introspection_reader` (used by `agent-introspection diagnose`, Dashboard server, and remote SSH-tunnel configs):**
     - `GRANT SELECT ON introspection.* TO introspection_reader`
     - `GRANT SELECT ON system.view_refreshes TO introspection_reader` (for `asOf` freshness checks)
     - **Explicitly ZERO grants** on `signoz_logs.*`, `signoz_traces.*`, `signoz_metrics.*`, or `system.query_log` (which could contain raw query literals).
     - `readonly = 2` enforced at the user profile level (`SETTINGS readonly = 2`).
2. **Enforce in `doctor` and CLI config loading:**
   - Update `agent-introspection doctor` to verify that the configured `diagnose`/dashboard ClickHouse credentials **fail** `SELECT 1 FROM signoz_logs.distributed_logs_v2 LIMIT 1` with `ACCESS_DENIED` (proving isolation is active rather than running as `default`).
   - Never expose raw SigNoz tables through any `agent-introspection` subcommand used by agents.

---

### Layer 4: Agent Runtime & Investigation Workflow Guardrails

**Goal:** Prevent an investigating agent from re-exposing secrets by reading local secret files or re-running leaking commands during triage.

1. **Tool-level read-deny guardrails (`jev-guard` / `PreToolUse` hooks):**
   - Block (or require explicit interactive human approval for) reads/dumps of `.env*` (excluding `.env.example`/`.env.sample`/`.env.template`), `~/.ssh/*`, `*.pem`, `*.key`, `~/.aws/credentials`, `~/.npmrc`, `~/.netrc`, `~/.pypirc`, `~/.docker/config.json`, and bare `env`/`printenv` calls.
   - Because `Safety` already tracks `sensitive_access` (`env_file`, `ssh_or_key_file`, `credential_file`, `env_dump`), keep the guardrail pattern set synchronized with `003_views.sql:2690-2715`.
2. **Output-side hook redaction before OTel export:**
   - For harnesses with custom OTel/hook exporters under our control (`oh-my-pi`, `agy-otel`, `hooks.py`), scrub `SQL_DIAGNOSTIC_REDACTIONS` on tool outputs and error strings _before_ OTel export so secrets never even reach SigNoz raw tables in the first place.
   - Note: For third-party harnesses (`codex`, `claude-code`) whose native OTel exporters we do not control, Layer 1 (ingest) + Layer 2 (egress) + Layer 3 (ClickHouse RBAC) remain the primary deterministic boundary.
3. **Structured investigation mode for agents (`diagnose themes --theme TH-13`):**
   - Return `matched_snippet` (Layer 1, pre-redacted) + `file_target` (home-stripped, query-stripped) + `event_family`/`kind`/`surface` + `guidance` field instructing automated consumers to inspect _patterns and code paths_ rather than opening credential files.

---

## 4. Verification & Regression Test Matrix

Every hardening control must be proven with deterministic automated tests (Tier 1 & Tier 2):

| Test                                                                       | Tier                   | What It Proves                                                                                                                                                                                                                                                                                                                                                                                                                             |
| :------------------------------------------------------------------------- | :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Canary secret egress suite (Python)**                                    | T1                     | Inject synthetic `sk-proj-...`, `ghp_...`, `AKIA...`, `postgres://u:SecretPass99@h/db`, `Bearer ...`, `-----BEGIN PRIVATE KEY-----`, and `eyJ...` JWT into mock ClickHouse rows for `diagnose themes`, `diagnose session`, `--output` JSON files, and `FactsError` stderr messages; assert **zero** canary substrings survive in stdout, disk output, or stderr, and verify fail-closed behavior if a mock scrubber leaves a match behind. |
| **Canary secret egress suite (Dashboard TS)**                              | T1                     | Inject the same synthetic canary set into mocked ClickHouse `Query` responses in `dashboard/server.test.ts` across `/api/view?view=safety`, `/api/session`, `/api/session/calls`, `/api/session/signals`, and `503` error paths; assert **zero** canary bytes survive in HTTP response bodies.                                                                                                                                             |
| **Python <-> TS egress regex parity test**                                 | T1                     | Assert that `dashboard/server/egress-redact.ts` catches every secret pattern defined in `redact.EXPOSURE_KIND_PATTERNS` (zero drift between CLI and Dashboard).                                                                                                                                                                                                                                                                            |
| **Unknown OTel attribute canary (`select_logs.sql` / `select_spans.sql`)** | T2 (Docker ClickHouse) | Insert a span/log containing an unexpected attribute key (`mcp.debug_payload = "token=ghp_CanarySecret12345"`) into `signoz_*`; run loaders; assert the raw secret does **not** appear anywhere in `introspection.logs` or `introspection.spans` and the unknown key name is recorded for audit.                                                                                                                                           |
| **Pre-redacted `exposure_snippet` safety test**                            | T1 + T2                | Feed real-looking secrets across all 8 `secret_exposure` kinds into `hooks.py` and `select_logs.sql`; assert `exposure_snippet` preserves surrounding non-secret structure (`curl -u [REDACTED]`) and passes `detect_exposure_kinds(snippet) == ()`.                                                                                                                                                                                       |
| **ClickHouse RBAC isolation test**                                         | T2 (Docker ClickHouse) | Connect as `introspection_reader`; assert `SELECT` succeeds on `introspection.safety_events_snapshot` and fails with `ACCESS_DENIED` on `signoz_logs.distributed_logs_v2` and `signoz_traces.distributed_signoz_index_v3`.                                                                                                                                                                                                                 |

---

## 5. Phased Implementation Plan

1. **Phase 1 — Fail-Closed Egress Gate (Highest ROI, Zero Schema Risk):**
   - Implement `src/agent_introspection/egress.py` and wire into `cli/app.py` (`_emit`, `_fail`) and `cli/diagnose.py` (`_write_output`).
   - Implement `dashboard/server/egress-redact.ts` and wire into `dashboard/server.ts` (`json`) and `dashboard/server/clickhouse.ts` (`shortMessage`).
   - Land full Python + TS canary egress tests and regex parity tests.
2. **Phase 2 — Pre-Redacted Structural Snippets (`exposure_snippet`):**
   - Add `x.exposure_snippet` in `select_logs.sql` and `hooks.py`, expose `snippet` on `safety_events` (`003_views.sql`), `diagnose themes --theme TH-13`, `diagnose session`, and `/session?tab=safety`.
   - Eliminates the main reason agents try to read source files or raw traces during leak triage.
3. **Phase 3 — ClickHouse RBAC Isolation (`introspection_reader`):**
   - Add `introspection_reader` role provisioning to `facts install` / host setup docs and add an isolation check to `agent-introspection doctor`.
   - Switch `diagnose`, Dashboard service, and remote tunnel configs to `introspection_reader`.
4. **Phase 4 — Write-Time `attrs_string` Allowlist & Producer Drift Alerting:**
   - Replace denylist-only filtering in `select_logs.sql` / `select_spans.sql` with a tested key allowlist + universal value redaction + `x.dropped_attr_keys` audit visibility in `Pipeline > Sanitization audit`.
