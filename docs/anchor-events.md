# Anchor Events

This document defines the deterministic Stage 1 **Anchor Event** taxonomy (`AE-01`–`AE-20`) and capture contracts across ClickHouse (`introspection.*`) and local git/AST extraction. Authoritative per-signal routes and harness coverage live in `src/agent_introspection/facts/sql/signal_support.toml` and `dashboard/src/views/glossary/catalog.ts`.

## Capture Principles

1. **Project-bucket first (Stage 0 prerequisite):** Attribute every event to a canonical `project_bucket` so findings are evaluated against each repository's baseline capabilities and bucket class rather than pooled indiscriminately.
2. **Neutral deterministic capture:** Stage 1 records factual events and measurements only — never thematic opinions. Thematic evaluation happens in Stage 2 ([Analysis Themes](./analysis-themes.md)) under `Deterministic Process > Local Statistical/NLP > Jev Action > LLM`.
3. **Isolated semantic layer:** Non-deterministic prompt/text judgments live in a strictly separated, version-tagged Jev layer (`classifier_version`, `question_version`) rather than mixed into deterministic streams.
4. **Source-of-truth hierarchy:** Prefer `introspection.daily_anchor_rollups` for long-horizon (`>90d`) daily series, `introspection.*_snapshot` views for `<=90d` detail, raw persistent tables (`spans`, `logs`, `hook_events`, `canonical_events`) only where snapshots omit fields or sessions have aged out, and local git/AST extraction for structural code quality (`AE-15`, `AE-16`, `AE-18`).

## Facts Store Architecture (6 Registered Harnesses)

Registered harnesses in `signal_support.toml`: `claude-code`, `codex-app-server`, `codex_cli_rs`, `codex_exec`, `oh-my-pi`, and `antigravity-cli` (plus candidate profile `opencode`).

| Layer                                                                        | ClickHouse Objects (`introspection.*`)                                                                                                                                          | Role                                                                                                                                                             |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Persistent base tables** (never dropped)                                   | `spans`, `logs`, `hook_events`, `canonical_events`, `prompt_labels`, `probe_runs`, `daily_anchor_rollups`                                                                       | Retain sanitized telemetry beyond SigNoz retention, edge/ingest canonical `agent-introspection/1` events, Jev v3 labels, canary probes, and 365d+ daily rollups. |
| **Core views & 90d split snapshots** (`_history` + `_recent` -> `_snapshot`) | `usage_events`, `task_outcomes`, `tool_calls`, `user_signals`, `model_calls`, `model_call_attempts`, `task_diagnostics`, `safety_events`                                        | Materialized 90d query surfaces (`SNAPSHOT_DAYS = 90`, 7d recent boundary, 1.5 GiB refresh cap).                                                                 |
| **Supporting live views**                                                    | `session_buckets`, `hook_tool_calls`, `hook_rows`, `sidecar_judges`, `codex_spawn_sessions`, `instruction_loads`, `hook_executions`, `delegation_topology`, `delegation_events` | Read-time project attribution, delegation DAGs, instruction loads, hook telemetry, and sidecar judges.                                                           |
| **RBAC pipeline views**                                                      | `pipeline_raw_freshness`, `pipeline_raw_parity`, `pipeline_raw_sanitization`, `pipeline_raw_spool`, `pipeline_raw_unregistered_services`                                        | Server-side pipeline checks so the dashboard (`introspection_reader`) never queries `signoz_*` tables directly.                                                  |

## Universal Keys Attached to Every Anchor Event

- **Project attribution (Stage 0, `project_buckets.py`, `session_buckets`):**
  - `project_bucket`: canonical workspace/repo key inferred from `workdir`, `cwd`, `x.workdir`, `targets`, `repo_key`, and Codex `trace_id`/`thread.id` -> `cwd` bridges (normalizing worktrees and subdirectories into one canonical bucket).
  - **9 `BUCKET_CLASSES`** grouped into **3 `ACTIVITY_CATEGORIES`**:
    - `code_generation`: `code_repo`, `config_tooling`
    - `prose_generation`: `docs_planning`, `personal_chat`, `system_memory`
    - `sandbox_automation`: `eval_sandbox`, `scratch_tmp`, `automated_bot`
    - plus `unattributed` (excluded by default; opt-in via `include_unattributed`).
  - `project_baseline`: language stack and point-in-time configured gates (`AE-18`).
- **Session, temporal, and execution identity:**
  - `session_id`, `root_session_id`, `trace_id`, `turn_id`, `timestamp_utc`, `event_date_utc`, `iso_week`, `host_name` (`x.host_name` / `hook_events.host`).
  - `harness`, `harness_version`, `model`, `response_model`, `reasoning_effort`, `service_tier`.
  - `actor_role` (`root` vs. `subagent` + `nesting_depth`) and `is_clean_interactive` (separating interactive engineering sessions from automated/bot/eval/cron runs).
  - `regime_markers`: links to active model/harness/verifier/instruction regimes (`AE-18`, `AE-19`).
- **Provenance:** `source_store` (`introspection_facts`, `otel_raw`, `git_history`, `static_ast`), `extractor_version`.

---

## Anchor Event Families

### AE-01: Tool Executions & Failures (Built-in, CLI, and MCP)

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Every tool call and outcome (`succeeded`, `failed`, `policy_blocked`, `aborted`) across built-in file tools, shell, git/`gh`, web/browser tools, and MCP servers; failure subtype (`error_category`, `failure_class`, `failure_signature`, `failure_signature_hash`), compound shell `segments`, payload sizes (`arguments_length`, `output_length`), mechanical retry/workaround/exact-args re-read (`arguments_hash`) / orphan-read sequences, `<60s` error bursts, 2-step error cascades, and failure recovery cost.
- **Primary sources:** `introspection.tool_calls_snapshot` (`003_views.sql`, `command_shape.sql` — skips `git add`/`stage` in compound chains to extract the terminal mutating git subcommand) + `introspection.logs` (`mcp_server_connection`, `mcp_server.name`, `mcp_tool.name`).
- **Active caveats:** `output_length` is populated on Codex (preview-capped) and not uniformly emitted across all harnesses; consult `signal_support.toml` per harness.

### AE-02: Provider & Model API Failures

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** HTTP `4xx`/`5xx`, `429` rate limits, overloads, stream disconnects, retries/exhaustion, empty/truncated completions, abnormal TTFT/latency spikes, and malformed tool-call JSON / schema errors.
- **Primary sources:** `introspection.model_calls_snapshot`, `introspection.model_call_attempts_snapshot`, `introspection.logs` (`api_error`, `internal_error`), `introspection.spans` (`gen_ai.response.finish_reasons`, `stop_reason`), and `introspection.hook_events` (`retry`).
- **Active caveats:** Malformed tool-call JSON is detected via `tool_calls_snapshot` `error_category = 'runtime_or_syntax'` / `failure_signature` until harnesses emit a dedicated model schema-error counter.

### AE-03: User Interaction & Friction Signals

- **Capture mode:** Deterministic interaction stream + separate versioned Jev v3 classifier layer
- **Events captured:**
  - _Deterministic:_ interrupts/cancels/aborts, mid-turn steering, reply latency, prompt character length, permission approvals/rejections (`user_rejected_tool`), silent walk-aways (`ended_on_failed_tool`, `abandoned_red_verify`), `<60m` session-reboot "do-over" pairs, root-only multi-session concurrency (`±5m`), bout duration / contagion windows, and talk-to-action verbosity (`output_tokens / tool_calls`).
  - _Jev v3 layer (`facts/classify_rubric.py` / `facts/classify.py`, `CLASSIFIER_VERSION = 3`, TypeSafe AI `jev-1.14.0`, with calibrated thresholds, `has_friction` gate, and `COMMON_QUESTIONS` / `FOLLOWUP_ONLY_QUESTIONS` split):_ `task_type`, `correction`, `correction_kind`, `sentiment`, `friction_target` (`assistant`, `environment_or_tooling`, `external_or_user`, `none`), `proactive_gap`, `handoff_intent`, `handoff_any_fits`, `prompt_specificity`, `complexity`, `rework_severity`.
- **Primary sources:** `introspection.user_signals_snapshot`, `introspection.hook_events`, `introspection.task_diagnostics_snapshot`, and `introspection.prompt_labels FINAL`.
- **Active caveats:** Claude Code terminal interrupts are under-reported in OTel and cross-checked via `hook_events` `tool_failure` (`interrupted = 1`). Prompt labelling requires opt-in prompt export and `[labels] typesafe_key_command`.

### AE-04: Verification Runs, Outcomes, Timing & Test Execution

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Every `action_kind = 'verify'` run and outcome across all 9 `verification_kinds` (`command_shape.py` / `command_shape.sql`: `unit_test`, `integration_test`, `e2e_test`, `smoke`, `full_gate_suite`, `build`, `lint_format`, `typecheck`, `ci_remote`), timing relative to last source edit (`fresh`, `stale`, `pre_commit_only`, `ci_only`, `none`), `gate_run`, `duration_ms`, zero-edit red-to-green flakes, and post-failure test-file edits paired with `AE-15` AST diffs.
- **Primary sources:** `introspection.tool_calls_snapshot` and `introspection.task_diagnostics_snapshot` (`verify_depth`, `verified_after_last_edit`, `last_verify_passed`, `abandoned_red_verify`, `test_file_edited`).

### AE-05: Build, Compile & Runtime / App Failures

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Build/transpile/bundle failures, static typecheck errors, dev-server startup crashes, port/binding conflicts, DB migration failures, and runtime stack traces.
- **Primary sources:** `introspection.tool_calls_snapshot` (`outcome = 'failed'`, `error_category IN ('build_compile', 'runtime_or_syntax')`, `has(verification_kinds, 'typecheck')`, and `failure_signature`).
- **Active caveats:** Browser console errors and failed browser HTTP requests are not natively emitted to OTel unless surfaced through tool failure signatures.

### AE-06: Behavior & Instruction Loads

- **Capture mode:** Deterministic (ClickHouse telemetry + local file sizing)
- **Events captured:** Explicit skill activations (`skill_activated`, `codex.skill_invocation`, OMP `skill`), plugin loads (`plugin_loaded`), `SKILL.md` / `AGENTS.md` / `CLAUDE.md` / reference file reads (`explore_read`), hook-injected context character counts (`hook_execution_complete`), load timing, and post-compaction re-reads.
- **Primary sources:** `introspection.instruction_loads`, `introspection.logs`, `introspection.tool_calls_snapshot`, and `AE-18` repo file sizes.
- **Active caveats:** Implicit session-start system-prompt injection of root `AGENTS.md`/`CLAUDE.md` (without an explicit `Read`) is inferred deterministically from `AE-18`.

### AE-07: Compaction & Context-Reset Events

- **Capture mode:** Deterministic (explicit compaction events + token step-down fallback)
- **Events captured:** Timestamp, trigger (`auto` vs. `manual` where emitted), context tokens before/after compaction, compaction index (`1st`, `2nd`, `3rd+`), and post-compaction re-reads.
- **Primary sources (`005_diagnostics.sql`):**
  - Explicit events (preferred whenever present): `claude-code` (`logs` `event_name = 'compaction'`) and `oh-my-pi` (`hook_events` `producer = 'omp' AND event_type = 'compaction'`).
  - Step-down fallback (for harnesses/sessions without explicit events): `lagInFrame` over root `usage_events_snapshot` comparing `input_tokens` directly (because `usage_events.input_tokens` already includes cached and cache-creation tokens — never re-add them) where `prev_ctx >= 40_000`, `ctx < prev_ctx * 0.65`, and `(prev_ctx - ctx) >= 25_000`.
- **Active caveats:** Codex does not emit an explicit compaction event (relies on step-down inference). Always prefer explicit compaction events on Claude Code so auxiliary/side-chain calls cannot inflate naive drops.

### AE-08: Prompt-Cache Events

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Per-call `input_tokens`, `cached_input`, `cache_creation_input`, `cache_creation_5m_tokens` vs. `cache_creation_1h_tokens` (Claude Code `api_request`), `cache_hit_ratio`, mid-session cache cliffs (`cache_cliff`, `min_cache_rate`) matched to preceding triggers (tool-list changes, skill loads, compactions, idle gaps >TTL), and unredeemed cache writes.
- **Primary sources:** `introspection.usage_events_snapshot`, `introspection.task_diagnostics_snapshot`, and `introspection.logs` (`api_request`).
- **Active caveats:** Separate `5m`/`1h` TTL buckets are currently emitted by Claude Code only; other harnesses report aggregate cache write tokens.

### AE-09: Session, Turn, Latency, Token/Spend & Topology Metrics

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Turn counts, wall/model/tool/wait durations, duration bands (`<30m`, `30–60m`, `>=60m`), model steps, TTFT, throughput, token breakdown (`input`, `output`, `reasoning`, `subagent_tokens`), context-bloating velocity, `service_tier`, API spend (`cost_usd`, `subagent_cost_usd`), Turn-1 errors, multi-agent delegation DAGs (depth, concurrent children, self-loops), and daily `(harness, model, effort, tier)` drift vectors.
- **Primary sources:** `introspection.task_diagnostics_snapshot`, `introspection.model_calls_snapshot`, `introspection.delegation_topology`, `introspection.delegation_events`, `introspection.spans`, `introspection.logs`, and `introspection.hook_events`. Root model attribution filters strictly to root spans (`is_subagent = 0`, excluding `codex-auto-review`), and untasked descendant subagent tokens/cost roll up to parent tasks without double-counting (`003_views.sql`, `005_diagnostics.sql`).

### AE-10: Code Touch, Diff Mechanics & Code Comments

- **Capture mode:** Deterministic (ClickHouse tool calls + local git diff analysis)
- **Events captured:** File reads/edits/creates/deletes, repeat-edit index, `ABAB` file ping-pong, multi-directory scatter (`>=3` dirs), `24h`/`7d` cross-session same-file rework, diff `+/-` LOC, 90-day historical co-change siblings (`git_cochange.py`), and added/modified code comments tagged by subtype (`suppression_bypass`, `todo_fixme_hack`, `doc_or_explanatory`).
- **Primary sources:** `introspection.tool_calls_snapshot` (all buckets) + `diagnose extract` (`git_extract.py`, `git_cochange.py` for on-disk git repos).
- **Active caveats:** Raw diffs, LOC deltas, co-change graphs, and comment text are intentionally excluded from telemetry and are available only for on-disk git repos. Concurrent-agent file-write collisions are not currently collected (`file_collisions = None`).

### AE-11: Git, VCS & Delivery Lifecycle Events

- **Capture mode:** Deterministic (ClickHouse tool calls + local git metadata)
- **Events captured:** Branch, stage, commit attempts (with terminal subcommand parsing across compound `git add && git commit` chains via `command_shape.sql`/`command_shape.py`), `gate_run`, `--no-verify` / `HUSKY=0` bypasses (`gate_bypass`), rebase/merge conflicts, push, `gh pr` / `gh run` calls, `post_edit_vcs_diff` self-checks, and revert/fixup commits (`git_extract.py`).
- **Primary sources:** `introspection.tool_calls_snapshot` (`command_head IN ('git', 'gh')`) and local `git log`.

### AE-12: Hook, Guardrail & Policy Events

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Hook invocations (`PreToolUse`, `PostToolUse`, `Stop`, extension handlers), hook latency, decisions (`allow`, `deny`, `ask`, `policy_blocked`, `advisory`), cancellations/timeouts, blocking vs. non-blocking errors, and post-hook recovery vs. loops.
- **Primary sources:** `introspection.hook_executions`, `introspection.logs` (`hook_execution_start`, `hook_execution_complete`, `hook_registered`), `introspection.tool_calls_snapshot` (`outcome = 'policy_blocked'`), `introspection.user_signals_snapshot` (`source IN ('hook', 'AutomatedReviewer')`), and optional P5-safe local bridges (`extract_bridges.py` for `agent-rails` / `jev-guard` metadata).

### AE-13: Environment, Sandbox & Workspace Friction

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Sandbox/permission blocks (`permission_sandbox`), missing binaries/dependencies (`env_missing`), missing paths (`path_not_found`), timeouts/OOM (`timeout_oom`), build/compile & runtime errors, broken git worktrees, and unreachable local services.
- **Primary sources:** `introspection.tool_calls_snapshot` (with refactored `error_category` precedence in `003_views.sql`: `build_compile` and `path_not_found` classified before `env_missing`, plus expanded `runtime_or_syntax` / `test_or_lint` / `cli_usage` rules), `failure_signature_hash`, and Codex `codex.sandbox_outcome` / `user_signals_snapshot`.

### AE-14: Task Boundary & Terminal Outcome Anchors

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Task `start_ts`/`end_ts`, structural terminal status (`is_structural_clean`, `errored`, `interrupted`, `steered`, `outcome_state`, `behavioral_regime`), `is_clean_interactive`, and mutation flags (`edited_source_code`, `edited_code`, `edited_docs_config`, `edited_untargeted`).
- **Primary sources:** `introspection.task_diagnostics_snapshot` and `introspection.task_outcomes_snapshot`, paired with `AE-03` (`ended_on_failed_tool`) and `AE-04` (`abandoned_red_verify`).
- **Contract:** Never use retired legacy `archetype` or circular `clean_completion`; use orthogonal `behavioral_regime`, `outcome_state`, `is_structural_clean`, and `is_clean_interactive`.

### AE-15: Per-Language Symbol, Feature & Test Structural Snapshots

- **Capture mode:** Deterministic (`diagnose extract`, `ast_metrics.py` over local git commits)
- **Events captured:** Before/after/delta metrics for `created` vs. `modified` production and test files (`is_test_file`): file & symbol SLOC, parameter arity, cyclomatic/cognitive complexity, max nesting depth, import fan-out, type-safety escapes (`any`, `type: ignore`, `@ts-ignore`, `noqa`, `unsafe`), swallowed catches, paired test deltas, and test-specific complexity (in-test control flow, mock-to-assertion ratio, zero-assertion tests, `sleep`/`setTimeout` markers).
- **Implementation (`ast_metrics.py`):** Uses Python stdlib `ast` for Python and pure-Python regex/brace structural analyzers for TypeScript/JavaScript and Go (zero external runtime parser dependencies).
- **Active caveats:** Requires local git history on disk; commits are matched to agent sessions via `(project_bucket, timestamp window, file overlap)` (`agent_matched` vs. `unmatched_commit`).

### AE-16: Longitudinal Symbol, Feature & Test Fault-Linkage

- **Capture mode:** Deterministic forward interval join (`fault_linkage.py`)
- **Events captured (`24h`, `7d`, `30d` windows):** Downstream faults linked to a symbol/file — build/runtime failures (`AE-05`), test failures (`AE-04`), edit mismatches (`AE-01`), user corrections (`AE-03`), revert/fixup commits (`AE-11`), post-creation rework churn, monotonic complexity ratcheting, and test maintenance drag.
- **Active caveats:** File-level linkage is exact across all events; symbol-level linkage is exact for `AE-15` rework/ratcheting and stack traces naming symbols.

### AE-17: Telemetry, Sidecar-Judge & Pipeline Integrity Events

- **Capture mode:** Deterministic (ClickHouse cross-store/cross-host audits & canary probes)
- **Events captured:**
  - Host & store parity: `attrs_string['x.host_name']` (stamped in `select_logs.sql` / `select_spans.sql`) vs. `hook_events.host`, hook-vs-OTel session anti-joins (`hook_otel_parity`), `pipeline_raw_*` RBAC checks, and spool delivery gap classification (`signoz`, `facts_store`, `signoz_and_facts`).
  - Sidecar LLM judges: `introspection.sidecar_judges` (`Advisor:*`, `judgment *`, `execute_tool advise`). _(Note: `codex.guardian_probe_comparison` is excluded at load time in `select_logs.sql` and listed under `[[excluded]]` in `signal_support.toml`.)_
  - Classifier health: `introspection.prompt_labels FINAL` by `(classifier_version, question_version, status)` including `failed` / `relabel_failed` and head disagreements.
  - Micro-canary probes: `introspection.probe_runs` populated via `agent-introspection probe run`.

### AE-18: Point-in-Time Project Baseline & Capability Snapshots

- **Capture mode:** Deterministic (`scope_baseline.py`, `git ls-tree` at historical commits)
- **Events captured:** Active commit's language composition, verification gates (`.pre-commit-config.yaml`, `checks/install.sh`, `checks/run.sh`, test runners, linters/typecheckers, `.github/workflows`), and governance/instruction artifacts (`AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, `.agentrails`) with byte/token sizes so Stage 2 never projects today's gates backward onto historical sessions.

### AE-19: Temporal Trends & Regime-Change Markers

- **Capture mode:** Deterministic (`trends.py`, `dashboard/server/trend-classifier.ts`, `glossary/catalog.ts`)
- **Events captured:**
  - Normalized daily rates compared across **`14d vs. prior 42d`** (`DEFAULT_RECENT_DAYS = 14`, `DEFAULT_PRIOR_DAYS = 42`; sensitivity `30d vs. 60d`; `calendar` and `active_days` modes; floors `MIN_TREND_TASKS = 20`, `MIN_TREND_ACTIVE_DAYS = 14`).
  - Trend states: `improving_resolved`, `improving_partial`, `persistent_flat`, `worsening_emerging`, `episodic_spike`, `insufficient_history` (plus `unavailable` for `TH-13` when daily safety queries fail). _(CUSUM control charts live separately in `diagnosis/drift.py`, not `AE-19`.)_
  - Regime-change markers: model/harness/effort share shifts (`AE-09`), git gate/instruction commit timestamps (`AE-18`), hook changes (`AE-12`), and classifier version breaks (`AE-17`).

### AE-20: Session Safety Exposures & Guardrail Events

- **Capture mode:** Deterministic metadata-only boundary tagging (zero raw secrets stored; fail-closed egress sanitization)
- **Events captured:**
  - **Pre-sanitization exposures (`foundation/redact.py`, `telemetry/protocol/redact.ts`):**
    - _Secret / credential categories:_ `prefixed_key`, `pem_key`, `uri_password`, `kv_secret`, `auth_header`, `cli_basic_auth`, `jwt`, `cred_attr`.
    - _Exposure tiers (`004_safety.sql`):_ strictly split into **`compromise`** (real credential exposure) vs. **`test_fixture_warning`** (synthetic/fixture/example markers, tracked via `x.exposure_fixture_kinds` and 14d-vs-42d `fixture_warning_spike`).
    - _PII (separated from secrets):_ `email` (excluding git headers/noreply; routine `home_path` rewrites are excluded from `AE-20` security counts).
    - _Exposure surfaces:_ `prompt`, `tool_arguments`, `tool_output`, `error_output`, `otel_attr`.
  - **Guardrail & target events:** `guard.rejections`, `guard.policy_blocked`, `guard.sandbox`, `guard.gate_bypass`, sensitive file `targets` (`.env*`, `~/.ssh/*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `.aws/`, `.npmrc`, `.netrc`), and unsafe command shapes (`env`/`printenv`, `curl|sh`, `chmod 777`).
- **Primary sources:**
  - Boundary taggers: `select_logs.sql`, `select_spans.sql`, `telemetry/protocol/otlp-scrub.ts`, `telemetry/relay/capture/`, and `telemetry/gateway/enrich.ts` (pre-redaction tagging over `tool_arguments`, `error_output`, and `prompt` — **not** `tool_response`/`tool_output` — plus <=96-char redacted `x.exposure_snippet` with fail-closed `[REDACTED_CONTEXT]`).
  - Query store: `introspection.safety_events` view and materialized **`introspection.safety_events_snapshot`** (90d split snapshot, plus live bounded fallback and `_theme_safety_daily_sql` for daily trends; `daily_anchor_rollups` stores `policy_blocked_calls` and `gate_bypasses`, not secret/PII exposure counts).
- **Active caveats:** Hook-based adapters (`claude-code`, `oh-my-pi`, `antigravity-cli`) do not scan `tool_response`/`tool_output` bodies; Antigravity CLI captures prompt text, tool targets, and tool arguments via hooks and local transcripts without tool response bodies. All gaps are disclosed via `signal_support.toml` coverage caveats.

---

## Intentionally Excluded Signals (Previously Falsified)

Excluded from Stage 1 anchor capture unless a new hypothesis justifies revisiting them:

- Raw inter-tool cadence volatility (`CV` / `P90/P50` — inverted artifact of healthy multi-phase read/test workflows).
- Naive cross-repo or cross-harness switch tax (falsified on clean interactive data).
- Edit-target Gini concentration (confounded proxy for edit count).
- Unstratified `orphan_reads` ratio (diverges by harness; track raw count stratified by harness under `AE-01` instead).
- Five-hour quota harmonics and weekend-effect flags (falsified).
- Legacy `archetype` and naive `clean_completion` labels (circular/distorted; replaced by `AE-14` orthogonal states).
- In-app feedback surveys (extreme abandonment and positive-selection bias).
- `codex.guardian_probe_comparison` logs (high-volume internal probe noise excluded at load time in `select_logs.sql`).
