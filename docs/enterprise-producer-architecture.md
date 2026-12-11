# Enterprise Producer Architecture RFC

A lean, security-first, enterprise-ready producer and ingestion architecture for **Agent Introspection** — replacing per-harness local toolchains (`hooks.py` + `activity-shim.sh` + `activity.ts` + `agy-otel`) with a **single zero-dependency `edge.mjs` edge layer** (including an opt-in local OTLP payload scrubber) feeding a **Central Ingest Service** that enforces an owner-controlled **Canonical Event Specification (`v1`)** in front of SigNoz and ClickHouse.

---

## 1. Architectural Principles

Every producer-side and ingestion change going forward must satisfy six principles:

1. **Maximally lean developer laptops:** Zero Python/`uv` installs, zero `node_modules`, zero `npm install`, zero build tools on client machines. Author in strict TypeScript in-repo; ship **one pre-bundled, zero-dependency `edge.mjs`** (~30–50 KB, Node 18+ stdlib only) that runs identically on macOS, Linux, and Windows and is trivially auditable by enterprise InfoSec.
2. **Zero raw payloads across the network (when edge scrubbing is enabled):** Raw source files (`Write`/`Edit`), tool outputs, inline command secrets, and non-opted-in prompts are stripped **on the developer's laptop** before bytes leave the machine — for **both** hook-based harnesses **and** opt-in native-OTLP producers (such as Codex).
3. **Own the specification centrally (Anti-Corruption Layer):** Downstream ClickHouse tables, views, CLI, and Dashboard only ever consume **our** Canonical Event Specification (`agent-introspection/v1`). Vendor OTel dialects and hook payload formats terminate inside small, golden-tested adapters in the Central Ingest Service — never leaking into ClickHouse SQL.
4. **Keep evolving logic off developer laptops:** `edge.mjs` contains _only_ the thin wire transport, privacy scrubber, and unavoidable local-file readers. Full `command_shape` parsing, `verification_kinds`, `gate_bypass`, `test_fixture_warning` classification, and harness normalization live on the Central Ingest Service so updates ship via a single server deploy.
5. **Non-blocking, fail-open, multi-session parallelism:** Hooks never stall or alter agent execution, never contend on shared locks across N concurrent sessions, and buffer atomically on disk when offline/off-VPN.
6. **Preserve native OTel where it provides irreplaceable signals:** Do not discard native OTel for harnesses that emit `ttft_ms`, per-API-call latency/generation rate, silent HTTP retries (`api_error`), `stream_disconnects`, `service_tier`, or `sandbox_outcome` (none of which exist in hooks or local transcripts).

---

## 2. End-to-End Architecture

```text
DEVELOPER LAPTOP (Node 18+ only — 1 single zero-dep file: edge.mjs)
┌────────────────────────────────────────────────────────────────────────────┐
│                                                                            │
│  [Claude Code]  ──hooks──► edge.mjs hook claude-code <event>               │
│                 ──OTLP───► (direct to Central Ingest OR local edge proxy)  │
│                                                                            │
│  [Oh-My-Pi]     ──ext────► edge.mjs hook omp <event> (or direct ESM import)│
│                 ──OTLP───► (direct to Central Ingest OR local edge proxy)  │
│                                                                            │
│  [Antigravity]  ──hooks──► edge.mjs hook agy <event>                       │
│                   (+ local transcript.jsonl & conversation_summaries.db)   │
│                                                                            │
│  [Codex]        ──OTLP───► [OPT-IN] edge.mjs proxy (127.0.0.1:4319)        │
│                              • Parses OTLP/HTTP JSON & protobuf (+ gzip)   │
│                              • Derives hashes/targets/error/exposure tags  │
│                              • Strips raw arguments, output & prompts      │
│                                                                            │
│  Shared Edge Core inside edge.mjs:                                         │
│    • Minimal Privacy Scrubber (shared regex core with dashboard TS)        │
│    • Lock-free atomic spool (~/.local/state/introspection-edge/spool/)     │
│    • Single-flight detached gzipped HTTPS flusher (bearer / mTLS / proxy)  │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ HTTPS (thin scrubbed canonical JSON
                                     │        + scrubbed/native OTLP)
                                     ▼
ENTERPRISE CENTRAL HOST (alongside SigNoz + ClickHouse)
┌────────────────────────────────────────────────────────────────────────────┐
│  Reverse Proxy / Gateway (corporate TLS, mTLS / Bearer auth)               │
│    ├── POST /v1/ingest          ──► Central Ingest Service                 │
│    └── POST /v1/{logs,traces}   ──► Central Ingest Service                 │
│                                                                            │
│  Central Ingest Service (introspection-ingest — Anti-Corruption Layer):    │
│    1. Per-harness adapters (codex, claude-code, omp, agy, cursor, ...)     │
│    2. Central defense-in-depth scrubbing (for hosts without local proxy)   │
│    3. All evolving analytics: command_shape, verification_kinds,           │
│       gate_bypass, test_fixture_warning, harness/bucket normalization      │
│    4. Emits clean Canonical Spec v1 OTLP ──► SigNoz Collector (:4318)      │
│                                                    │                       │
│                                                    ▼                       │
│                                       ClickHouse Facts Store               │
│                                     (introspection.* + Dashboard + CLI)    │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Canonical Event Specification (`agent-introspection/v1`)

All downstream ClickHouse views, CLI diagnostics, and Dashboard queries target **one** stable, vendor-independent schema emitted as OTLP logs/spans under scope `agent-introspection.canonical/1`.

### Common Envelope Metadata (Required on Every Event)

| Field             | Type                  | Description                                                                                                              |
| :---------------- | :-------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| `schema`          | `string`              | `"agent-introspection/1"`                                                                                                |
| `event_type`      | `enum`                | `turn`, `llm_call`, `tool_call`, `tool_result`, `approval`, `compaction`, `subagent`, `safety_event`                     |
| `ts`              | `string` (RFC3339 ns) | Event timestamp in UTC                                                                                                   |
| `harness`         | `string`              | Canonical harness ID (`claude-code`, `codex-app-server`, `codex_exec`, `codex_cli_rs`, `oh-my-pi`, `antigravity-cli`, …) |
| `harness_version` | `string`              | Producer binary version (for drift detection)                                                                            |
| `host_id`         | `string`              | Stable anonymized or corporate machine identifier                                                                        |
| `session_id`      | `string`              | Canonical session / conversation ID                                                                                      |
| `root_session_id` | `string`              | Root session ID for subagent trees                                                                                       |
| `turn_id`         | `string`              | Interaction / task / prompt correlation ID                                                                               |
| `workdir`         | `string`              | `$HOME`-normalized working directory (`~/Projects/...`)                                                                  |
| `source_mode`     | `enum`                | `"native_otel"`, `"edge_hook"`, `"edge_proxy"`, `"edge_transcript"`                                                      |

### Canonical Event Types

1. **`turn`**: `phase` (`start` | `end` | `interrupt` | `steer`), `duration_ms`, `errored`, `interrupted`, `thinking_tokens` (nullable), `prompt_id`, `prompt_hash`, optional `prompt_text` (only when `prompt_export = true`).
2. **`llm_call`**: `model_requested`, `model_served`, `reasoning_effort`, `service_tier`, `input_tokens`, `cached_input_tokens`, `cache_creation_tokens`, `cache_ttl_tier`, `output_tokens`, `reasoning_tokens`, `ttft_ms`, `duration_ms`, `attempt`, `outcome`, `error_class`, `stream_disconnected`.
3. **`tool_call`**: `call_id`, `tool_name`, `args_hash` (SHA-256 of canonical input), `targets` (`string[]`, `~`-normalized, query-stripped), `command_preview` (scrubbed command structure, capped, zero raw secrets), `command_head`, `command_sub`, `segment_count`, `verification_kinds`, `gate_run`, `gate_bypass`.
4. **`tool_result`**: `call_id`, `tool_name`, `outcome` (`succeeded` | `failed` | `aborted` | `refused`), `exit_code` (nullable), `duration_ms`, `error_signature` (scrubbed, `<=160c`), `error_signature_hash`, `error_class`.
5. **`approval`**: `call_id`, `tool_name`, `decision` (`approved` | `denied` | `policy_blocked` | `sandbox_denied`), `source` (`user` | `policy` | `sandbox` | `auto`), `rule_id` (metadata only).
6. **`compaction`**: `trigger` (`auto` | `manual` | `unknown`), `tokens_before`, `tokens_after`.
7. **`subagent`**: `parent_session_id`, `child_session_id`, `agent_type`, `turn_id`.
8. **`safety_event`**: `call_id`, `event_family` (`secret_exposure` | `pii_exposure` | `tool_refusal` | `sensitive_access`), `kind`, `surface` (`prompt` | `tool_arguments` | `tool_output` | `tool_call`), `exposure_tier` (`compromise` | `test_fixture_warning`), `snippet` (strictly pre-redacted, `<=96c`), `targets`.

_Compile-time parity benefit:_ Each harness adapter implements one TypeScript interface mapping into these 8 types, returning explicit `NOT_SUPPORTED` markers for fields a harness genuinely lacks — eliminating silent parity drift across SQL files.

---

## 4. Edge Component (`edge.mjs`) Detailed Design

### Build & Packaging

- **Source:** `edge/` TypeScript package inside this repository (sharing secret regex patterns directly with [egress-redact.ts](file:///Users/adamjackson/Projects/work/agent-introspection/dashboard/server/egress-redact.ts) and verified by the Python <-> TS parity suite).
- **Build output:** Single zero-dependency ESM file `dist/edge.mjs` bundled via `bun build --target=node --format=esm` (uses strictly Node 18+ built-ins: `node:fs`, `node:path`, `node:os`, `node:crypto`, `node:http`, `node:child_process`, `node:zlib`, `fetch`).
- **Distribution:** Single file dropped into `~/.local/lib/agent-introspection/edge.mjs` via Homebrew, corporate MDM, curl-with-SHA256, or `agent-introspection edge install`. Zero `npm install`, zero Python, zero OS code-signing hurdles.

### Mode 1 — Stateless Hook & Local-Reader Trigger (`edge.mjs hook <harness> <event>`)

Locked in as the **default execution model (Option 1A)** for simplicity and zero daemon maintenance:

- **Passive fail-open contract:** Always exits `0` and emits the exact passive response expected by the harness (empty stdout for Claude Code / `agy` `PreToolUse`, `{}` for `agy` lifecycle hooks, `{"decision":""}` for `agy` `Stop`). Never blocks or modifies tool approvals.
- **Fast local privacy scrubbing (before spooling):**
  - Bounds stdin read (e.g. max 2 MB) to protect against giant file writes.
  - Unconditionally drops raw `content`, `file_text`, `old_string`, `new_string`, `tool_response`, raw `tool_input`, and raw prompts (unless `prompt_export = true`).
  - Before dropping, derives only safe edge-required fields:
    - `args_hash`: SHA-256 of canonical `tool_input`.
    - `targets`: extracted file paths (`$HOME` -> `~`, query strings & URL userinfo stripped).
    - `command_preview`: scrubbed command line (running the core high-confidence secret regexes) capped at 512 chars — leaving full `command_shape` / `verification_kinds` / `gate_bypass` parsing to the Central Ingest Service!
    - `error_signature`: most specific error line, scrubbed, capped at 160 chars.
    - `exposure_kinds` + `exposure_snippet` (`<=96c`, fail-closed double-checked — replaced with `[REDACTED_CONTEXT]` if any secret pattern survives).
- **Unified Provider Adapters (Option 3A):**
  - `claude-code`: translates `PreToolUse`, `PostToolUseFailure`, `UserPromptSubmit`, `Stop` (optional local transcript thinking-token sum), `SubagentStart`, `PreCompact`.
  - `omp`: exposes the same edge scrubber as a direct ESM import for `activity.ts` (avoiding even a subprocess fork inside Oh-My-Pi!).
  - `agy`: absorbs `agy-otel`'s hook handlers + local `transcript.jsonl` (`PLANNER_RESPONSE` token/model extraction) and `conversation_summaries.db` (parent-child subagent links) into `edge.mjs`, retiring the separate `agy-otel` Python install.
- **Lock-free Multi-Session Parallelism:**
  - Each event writes one immutable JSON file via `writeFileSync(tmp)` + `renameSync(tmp, final)` into `~/.local/state/introspection-edge/spool/<epoch_ms>-<pid>-<rand>.json`.
  - Detached background flusher (`spawn(process.execPath, [edgePath, "flush"], { detached: true, stdio: "ignore" }).unref()`) acquires an atomic lockfile (`O_CREAT | O_EXCL` with stale-PID/mtime recovery). If another flusher is already active, it exits in `<2 ms`.
  - Flusher batches up to 50 spooled files into one gzipped HTTPS `POST` to `/v1/ingest`, deletes acked files, and enforces a bounded disk ring buffer (default: max 50 MB or 24 hours, evicting oldest files first when offline).

### Mode 2 — Opt-In Local Loopback OTLP Scrubber (`edge.mjs proxy`)

Included from day one so enterprise InfoSec or any raw-payload producer (especially **Codex**) can guarantee **zero raw arguments, outputs, or secrets ever cross the network**:

- **Config-gated per host / producer:**

  ```toml
  [edge.otlp_proxy]
  enabled = true                     # opt-in per host/enterprise policy
  listen = "127.0.0.1:4319"          # strictly loopback only
  upstream = "https://telemetry.corp"
  producers = ["codex", "claude-code", "oh-my-pi"]
  prompt_export = false              # strip prompt text at edge unless opted in
  ```

- **Zero-dependency OTLP/HTTP JSON + Protobuf (+ gzip) support:**
  - Accepts `POST /v1/logs`, `POST /v1/traces`, and `POST /v1/metrics` on `127.0.0.1:<port>`.
  - Handles `Content-Encoding: gzip` via `node:zlib`.
  - Handles both `application/json` and `application/x-protobuf` (needed because Codex's default `otlp-http` uses `protocol = "binary"` in `codex.toml`) via a minimal ~150-line zero-dep OTLP protobuf wire codec targeting only `ExportLogsServiceRequest` / `ExportTraceServiceRequest` (`Resource` / `Scope` / `LogRecord` / `Span` / `KeyValue` / `AnyValue`). Unknown protobuf fields are preserved verbatim so pass-through spans/metrics never lose fidelity.
- **Deterministic Edge Scrubbing on Native OTLP (especially Codex `codex.tool_result`):**
  - Inspects `codex.tool_result` (and any matching tool/prompt log or span):
    1. Computes `x.arguments_hash`, `x.targets` (`~`-normalized), `x.command_preview` (scrubbed), `x.failure_signature` (scrubbed, `<=160c`), `x.exposure_kinds`, `x.exposure_surface`, and fail-closed pre-redacted `x.exposure_snippet` (`<=96c`).
    2. **Deletes** raw `arguments`, `output`, `content`, `body`, `prompt`/`prompt_text` (when `prompt_export = false`), `error`/`errorMessage`/`error.message` (or replaces `error.message` with scrubbed signature), and credential attribute keys (`authorization`, `api_key`, `secret`, `password`, `*_token`).
    3. Re-encodes and forwards to `upstream` (spooling atomically to the shared edge spool if `upstream` is unreachable — giving Codex and Claude Code offline resilience for free!).
- **Fail-closed guarantee:** If protobuf/JSON parsing fails on a log/trace payload when strict InfoSec mode is enabled (`fail_closed = true`), the proxy drops the unparseable raw payload and logs a metadata-only parse-error counter rather than forwarding unredacted bytes upstream.
- **Lifecycle & Future Option 1B Upgrade Path:**
  - Managed via a tiny user LaunchAgent (macOS) / systemd user service (Linux) / Windows scheduled task when `otlp_proxy.enabled = true`.
  - **Future Option 1B (Performance Upgrade):** If heavy multi-agent bursts (>10 concurrent sessions) ever show cold-Node startup overhead on hooks, `edge.mjs proxy` can additionally expose a local Unix domain socket (`~/.local/state/introspection-edge/edge.sock`) so hook invocations become `<3 ms` socket writes to the already-warm process — zero protocol change to the Central Ingest Service.

---

## 5. Central Ingest Service (`introspection-ingest`)

Deployed alongside SigNoz and ClickHouse in front of the SigNoz OTel Collector (**Option 2A**):

1. **Endpoints:**
   - `POST /v1/ingest` — receives batched Canonical Spec v1 / pre-scrubbed hook envelopes from `edge.mjs`.
   - `POST /v1/logs`, `/v1/traces`, `/v1/metrics` — receives native OTLP (or proxy-scrubbed OTLP from `edge.mjs proxy`).
2. **Anti-Corruption Pipeline:**
   - **Identify & authenticate** client (`Authorization: Bearer ...` / mTLS client cert, host/org tagging).
   - **Adapter normalization:** Per-harness TypeScript/Python adapter (`codex`, `claude-code`, `omp`, `agy`, future `cursor` / `opencode`) converts incoming payload into Canonical Spec v1. Protected by golden-payload unit tests per harness version.
   - **Central defense-in-depth scrubbing:** Runs the full secret-redaction + raw-field-stripping pass even for laptops that send native OTel directly without `edge.mjs proxy`.
   - **Analytics enrichment (single source of truth):** Runs `command_shape`, `verification_kinds`, `gate_bypass`, `test_fixture_warning`, and `exposure_tier` enrichment centrally.
   - **Forward to SigNoz Collector:** Emits clean Canonical Spec v1 OTLP to SigNoz (`http://signoz-otel-collector:4318`), keeping SigNoz as the single observability bus and preserving ClickHouse loaders, `sanitization_audit`, and replayability untouched.
3. **Observability of the ingest layer itself:** Exposes `/healthz` and emits minimal self-telemetry (events accepted, events dropped/quarantined, adapter schema-drift warnings when unknown attributes appear).

---

## 6. Enterprise Security, Networking & Rollout Model

- **Authentication & Transport:** TLS 1.2+ with corporate Bearer token (read via command/Keychain/env, never hardcoded in shell history) or mTLS client certificates. Respects `HTTPS_PROXY`, `NO_PROXY`, and `NODE_EXTRA_CA_CERTS` out of the box via Node's runtime.
- **Multi-machine & MDM Deployment:**
  - Single-file distribution (`edge.mjs` + SHA-256 checksum) packaged via Homebrew tap, Jamf/Intune MDM, or internal artifact registry.
  - Per-machine config lives in one small TOML file (`~/.config/agent-introspection/edge.toml`): endpoint URL, auth command, enabled harnesses, `prompt_export`, and `otlp_proxy.enabled`.
- **Health & Compliance Verification (`doctor`):**
  - `edge.mjs doctor` verifies: Node >=18, hook wiring per harness, spool queue health (`pending`/`rejected`), upstream `/healthz` + auth, and (when `otlp_proxy.enabled = true`) runs a local synthetic canary through `127.0.0.1:<port>` asserting **zero** raw canary bytes leave the proxy.

---

## 7. Phased Migration Plan (Zero Disruption to Live Facts Store)

| Phase                                                       | Deliverable                                                                                                                                                                                                                                                                                                           | Compatibility / Rollout                                                                                                                                                                    |
| :---------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1 — `edge.mjs` Core + Hook Adapters**               | Author `edge/` in strict TS; bundle zero-dep `dist/edge.mjs`; implement shared scrubber, atomic spool, single-flight flusher, and `claude-code` + `omp` adapters emitting current OTLP hook schema directly to SigNoz.                                                                                                | Drop-in replacement for `hooks.py` + `activity-shim.sh` on developer laptops; **zero** ClickHouse or SigNoz changes required.                                                              |
| **Phase 2 — Opt-In Local OTLP Scrubber (`edge.mjs proxy`)** | Implement loopback `127.0.0.1:<port>` OTLP/HTTP JSON + protobuf (+ gzip) scrubber inside `edge.mjs` with canary tests proving zero raw `codex.tool_result` `arguments`/`output` egress.                                                                                                                               | Opt-in toggle (`[edge.otlp_proxy] enabled = true`). Codex/Claude/OMP point `endpoint` at `127.0.0.1:4319` when enabled; existing SigNoz + ClickHouse loaders keep working seamlessly.      |
| **Phase 3 — Unify `agy-otel` into `edge.mjs`**              | Port `agy-otel`'s hook handlers, `transcript.jsonl` reader, and `conversation_summaries.db` parent linker into `edge.mjs`'s `agy` adapter (plus add `exposure_kinds` tagging on `agy` tool arguments!).                                                                                                               | Retires the separate `agy-otel` Python install; all 4 harnesses run on **one** single-file `edge.mjs` artifact.                                                                            |
| **Phase 4 — Central Ingest Service & Canonical Spec v1**    | Deploy `introspection-ingest` in front of SigNoz Collector; move `command_shape`, `verification_kinds`, `gate_bypass`, and harness normalization out of ClickHouse SQL into Central Ingest adapters; add dual-read ClickHouse views so historical pre-v1 rows remain 100% queryable alongside Canonical Spec v1 rows. | Zero data loss (never drops `spans`, `logs`, `hook_events`, or `prompt_labels`). Enables 1-server enterprise deployments and trivial onboarding of new harnesses (Cursor, OpenCode, etc.). |
| **Phase 5 (Optional / On-Demand) — Option 1B Socket Mode**  | Add optional Unix-socket hook transport into `edge.mjs proxy` if sustained >10-session bursts ever exhibit Node cold-start overhead.                                                                                                                                                                                  | Pure client optimization; zero server or schema changes.                                                                                                                                   |
