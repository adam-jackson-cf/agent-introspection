# Anchor Events

This document defines the deterministic Stage 1 **Anchor Event** taxonomy (`AE-01`–`AE-20`) and capture contracts across ClickHouse (`introspection.*`), local trace import, and local git/AST extraction. Authoritative per-signal routes and harness coverage live in `packages/facts/sql/signal_support.toml` and `dashboard/src/views/glossary/catalog.ts`.

## Capture Principles

1. **Project-bucket first (Stage 0 prerequisite):** Attribute every event to a canonical `project_bucket` so findings are evaluated against each repository's baseline capabilities and bucket class rather than pooled indiscriminately.
2. **Neutral deterministic capture:** Stage 1 records factual events and measurements only — never thematic opinions. Thematic evaluation happens in Stage 2 ([Analysis Themes](./analysis-themes.md)) under `Deterministic Process > Local Statistical/NLP > Jev Action > LLM`.
3. **Isolated semantic layer:** Non-deterministic prompt/text judgments live in a strictly separated, version-tagged Jev layer (`classifier_version`, `question_version`) rather than mixed into deterministic streams.
4. **Source-of-truth hierarchy:** Prefer `introspection.daily_anchor_rollups` for long-horizon (`>90d`, up to `731d` in dashboard API) daily series, `introspection.*_snapshot` views for `<=90d` detail, raw persistent tables (`spans`, `logs`, `hook_events`, `canonical_events`) only where snapshots omit fields or sessions have aged out (`diagnose session` live fallback), and local git/AST extraction for structural code quality (`AE-15`, `AE-16`, `AE-18`).

## Facts Store Architecture (6 Registered Harnesses)

Registered harnesses in `signal_support.toml` (`[harnesses]`): `claude-code`, `codex-app-server` (alias `Codex Desktop`), `codex_cli_rs`, `codex_exec`, `oh-my-pi`, and `antigravity-cli` (plus candidate `[producers]` profile `opencode`; CLI/registry group `codex` expands to the three Codex harnesses).

| Layer                                                                        | ClickHouse Objects (`introspection.*`)                                                                                                                                                                   | Role                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Persistent base tables** (never dropped)                                   | `spans`, `logs`, `hook_events`, `canonical_events`, `prompt_labels`, `probe_runs`, `daily_anchor_rollups`                                                                                                | Retain sanitized telemetry beyond SigNoz retention, edge/ingest canonical `agent-introspection/1` events, Jev v3 labels, canary probes, and 365d+ daily rollups (`ReplacingMergeTree`).                      |
| **Ingestion & rollup MVs**                                                   | `load_{spans,logs,hook_events,canonical_events}` (1m), `sweep_*` (1h), `refresh_session_buckets` (20m), `refresh_daily_anchor_rollups_{today,history}` (2d hourly / 89d daily)                           | Incremental ClickHouse ingestion from SigNoz, `session_buckets_cache` materialization, and daily rollup refresh (older history backfilled via ephemeral `*_archive` tables in `packages/facts/rollups*.ts`). |
| **Core views & 90d split snapshots** (`_history` + `_recent` -> `_snapshot`) | `usage_events`, `task_outcomes`, `tool_calls`, `user_signals`, `model_calls`, `model_call_attempts`, `task_diagnostics`, `safety_events`                                                                 | Materialized 90d query surfaces (`SNAPSHOT_DAYS = 90`, `BOUNDARY_DAYS = 7`, `_recent` 20m refresh / `_history` daily refresh, `1536 MiB` memory cap, `768 MiB` spill cap).                                   |
| **Supporting live views & caches**                                           | `session_buckets`, `session_buckets_cache`, `hook_tool_calls`, `hook_rows`, `sidecar_judges`, `codex_spawn_sessions`, `instruction_loads`, `hook_executions`, `delegation_topology`, `delegation_events` | Read-time/cached project attribution, delegation DAGs, instruction loads, hook telemetry, and sidecar judges.                                                                                                |
| **Registry tables** (`002_registry.sql`, replaced on install)                | `signals`, `signal_routes`, `signal_support`, `signal_strays`, `signal_exclusions`, `harnesses`                                                                                                          | Materialized coverage matrix and enabled harness list loaded from `signal_support.toml`.                                                                                                                     |
| **RBAC pipeline views** (`SQL SECURITY DEFINER`)                             | `pipeline_raw_freshness`, `pipeline_raw_parity`, `pipeline_raw_sanitization`, `pipeline_raw_spool`, `pipeline_raw_unregistered_services`                                                                 | Server-side pipeline checks so the dashboard (`introspection_reader`) never queries `signoz_*` tables directly.                                                                                              |

- **Local trace import (`packages/facts/trace-import*.ts`, `facts import`):** Discovers and imports local trace files for `claude-code`, `codex`, `oh-my-pi`, and `antigravity-cli` directly into `introspection.spans`, `introspection.logs`, and (for `claude-code` and `oh-my-pi`) `introspection.hook_events` in 1,000-row batches using deterministic SHA-256 IDs (does not write to `canonical_events` or `signoz_*`), then refreshes snapshots and backfills older daily rollups when needed.
- **Retired objects (dropped on install):** `session_projects` / `session_project`, `task_labels*`, `daily_anchor_trends_calendar`, and `daily_anchor_trends_active`.

## Universal Keys Attached to Every Anchor Event

- **Project attribution (Stage 0, `packages/facts/project-buckets.ts`, `session_buckets` / `session_buckets_cache`):**
  - `project_bucket`: canonical workspace/repo key inferred via weighted voting across `cwd`, `workdir`, `x.workdir`, `agy.tool.workdir`, `targets` / `x.targets` / `agy.tool.targets`, `repo_key`, Codex `trace_id`/`thread.id` -> `cwd` bridges, and peer-session propagation across shared span traces (preferring non-scratch over scratch, direct over propagated, and normalizing worktrees and subdirectories into one canonical bucket).
  - **9 `BUCKET_CLASSES`** grouped into **3 `ACTIVITY_CATEGORIES`** (default dashboard/study scope: `code_generation`):
    - `code_generation`: `code_repo`, `config_tooling`
    - `prose_generation`: `docs_planning`, `personal_chat`, `system_memory`
    - `sandbox_automation`: `eval_sandbox`, `scratch_tmp`, `automated_bot`
    - plus `unattributed` (excluded by default; opt-in via `include_unattributed`).
  - **Interactive eligibility (`NON_INTERACTIVE_BUCKET_CLASSES`):** `eval_sandbox`, `automated_bot`, `scratch_tmp`, `personal_chat`, `system_memory`, `unattributed` are excluded from `is_clean_interactive = 1` (leaving `code_repo`, `config_tooling`, `docs_planning` with `is_structural_clean = 1`).
  - **Attribution guard (`packages/diagnosis/attribution-guard.ts`):** When default filters hide `unattributed`, checks recent `daily_anchor_rollups` (`<=30d`) and warns on `harness_attribution_drop` (`>=50%` unattributed and `>=10` tasks for a harness) or `high_unattributed_share` (`>=25%` overall and `>=20` tasks).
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
- **Primary sources:** `introspection.tool_calls_snapshot` (`003_views.sql`, `command_shape.sql` — skips `cd`/`pushd`/`popd`/`export`/`set`/`source` and `git add`/`stage`, strips up to 8 leading git flags, and promotes the terminal mutating git subcommand in multi-segment chains) + `introspection.logs` (`mcp_server_connection`, `mcp_server.name`, `mcp_tool.name`) + optional local `session_jsonl` bridge (`packages/diagnosis/bridges.ts`, `tool_output_bytes` distribution, currently Stage 1 extract only).
- **Active caveats:** `output_length` is populated on Codex (preview-capped / truncated at `>= 2086` chars) and not uniformly emitted across all harnesses; `antigravity-cli` `run_command` emits `agy.tool.status = 'ok'` when exit codes are absent, under-counting shell failures; `command_shape`/`verification_kinds`/`gate_run` coverage starts `2026-10-12`. Consult `signal_support.toml` per harness.

### AE-02: Provider & Model API Failures

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** HTTP `4xx`/`5xx`, `429` rate limits, overloads, stream disconnects, retries/exhaustion, empty/truncated completions, abnormal TTFT/latency spikes, and malformed tool-call JSON / schema errors.
- **Primary sources:** `introspection.model_calls_snapshot`, `introspection.model_call_attempts_snapshot`, `introspection.logs` (`api_error`, `api_retries_exhausted`, `internal_error`), `introspection.spans` (`gen_ai.response.finish_reasons`, `stop_reason`), and `introspection.hook_events` (`retry`).
- **Active caveats:** Malformed tool-call JSON is detected via `tool_calls_snapshot` `error_category = 'runtime_or_syntax'` / `failure_signature` until harnesses emit a dedicated model schema-error counter. `antigravity-cli` does not emit `ttft`, `retries`, or `service_tier`, and ~96% of `agy.chat` spans record `0s` or `<0.1s` duration.

### AE-03: User Interaction & Friction Signals

- **Capture mode:** Deterministic interaction stream + separate versioned Jev v3 classifier layer
- **Events captured:**
  - _Deterministic:_ interrupts/cancels/aborts, mid-turn steering, reply latency, prompt character length, permission approvals/rejections (`user_rejected_tool`), silent walk-aways (`ended_on_failed_tool`, `abandoned_red_verify`), `<60m` session-reboot "do-over" pairs, root-only multi-session concurrency (`±5m`), bout duration / contagion windows, and talk-to-action verbosity (`output_tokens / tool_calls`).
  - _Jev v3 layer (`packages/facts/classify-rubric.ts`, `packages/facts/classify.ts`, `prompt_label_thresholds.json`; `CLASSIFIER_VERSION = 3`, `QUESTION_VERSION = "1797bd6ea1360d94"`, TypeSafe AI `jev-1.14.0`, `PROMPT_CHAR_LIMIT = 12_000`, `JEV_INPUT_USD_PER_MTOK = 0.042`):_
    - `COMMON_QUESTIONS` (8, every turn): `task_type` (`bugfix`, `continue`, `docs`, `feature`, `investigate`, `ops`, `refactor`, `review`), `sentiment` (`frustrated`, `neutral`, `satisfied`), `handoff_intent` (`abort_pivot`, `answer_question`, `approve_continue`, `clarify_spec`, `new_task`, `nudge_finish`, `redirect_fix`), `handoff_any_fits` (threshold `0.35`), `prompt_specificity` (`0–2`), `complexity` (`0–2`), `has_friction` (gate threshold `0.6`), `friction_target` (`assistant`, `environment_or_tooling`, `external_or_user`, or `none` when `has_friction < 0.6`).
    - `FOLLOWUP_ONLY_QUESTIONS` (4, deterministically skipped & zeroed on `turn_index == 1`): `correction` (threshold `0.6` for `v3`, `0.5` for `< v3`), `correction_kind` (`hallucinated_claim`, `ignored_instruction`, `incomplete`, `incorrect_result`, `missed_context`, `passive_punt`, `wrong_approach`, `wrong_scope`; views/rollups add `unclassified_correction`), `proactive_gap` (threshold `0.8` in `prompt_label_thresholds.json`; note `select_daily_rollups.sql` and `TH-07` currently count `proactive_gap_next >= 0.5`), `rework_severity` (`0–2`).
    - Pre-classification pipeline redacts secrets/PII, strips harness/Orca preambles (`strip_harness_preambles`), and clips to `12,000` chars.
- **Primary sources:** `introspection.user_signals_snapshot`, `introspection.hook_events`, `introspection.task_diagnostics_snapshot`, and `introspection.prompt_labels FINAL`.
- **Active caveats:** Claude Code terminal interrupts are under-reported in OTel and cross-checked via `hook_events` `tool_failure` (`interrupted = 1`) and the optional local `session_jsonl` bridge. `antigravity-cli` does not emit `steer` events. Prompt labelling starts `2026-09-30` and requires opt-in prompt export plus `[labels] typesafe_key_command`.

### AE-04: Verification Runs, Outcomes, Timing & Test Execution

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Every `action_kind = 'verify'` run and outcome across all 9 `verification_kinds` (`packages/core/command-shape.ts` / `command_shape.sql`: `unit_test`, `integration_test`, `e2e_test`, `smoke`, `full_gate_suite`, `build`, `lint_format`, `typecheck`, `ci_remote`; substantive kinds exclude `lint_format` and `ci_remote`), timing relative to last source edit (`fresh`, `stale`, `pre_commit_only`, `ci_only`, `none`), `verify_depth` (8 ordered states: `V_NONE`, `V_STALE`, `V_RED`, `V_GREEN_FULL_GATE`, `V_GREEN_UNIT`, `V_GREEN_TYPECHECK`, `V_LINT_ONLY`, `V_CI_REMOTE`), `gate_run`, `duration_ms`, zero-edit red-to-green flakes, and post-failure test-file edits paired with `AE-15` AST diffs.
- **Primary sources:** `introspection.tool_calls_snapshot` and `introspection.task_diagnostics_snapshot` (`verify_depth`, `verified_after_last_edit` — `1` iff `edit_calls > 0` and depth in `V_GREEN_FULL_GATE`/`V_GREEN_UNIT`/`V_GREEN_TYPECHECK`, `last_verify_passed`, `abandoned_red_verify`, `test_file_edited`).
- **Active caveats:** On `antigravity-cli`, missing `run_command` exit codes cause `V_RED` and `abandoned_red_verify` to under-report (`0%`).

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
  - Explicit events (preferred whenever present): `claude-code` (`logs` `event_name = 'compaction'`, falling back to `hook_events` `event_type = 'compaction'`, with `inferred_compaction_count = 0`) and `oh-my-pi` (`hook_events` `producer = 'omp' AND event_type = 'compaction'` whenever explicit events exist for the session at `start_ts >= first_explicit_ts`, falling back to step-down inference otherwise).
  - Step-down fallback (Codex, Antigravity CLI, and `oh-my-pi` sessions without explicit hooks): `lagInFrame` over root `usage_events_snapshot` (`is_subagent = 0`, partitioned by `(harness, session_id, is_subagent, agent_id)`) comparing `input_tokens` directly (because `usage_events.input_tokens` already includes cached and cache-creation tokens — never re-add them) where `prev_input_tokens >= 40_000`, `input_tokens < prev_input_tokens * 0.65`, and `(prev_input_tokens - input_tokens) >= 25_000`.
- **Active caveats:** Codex and Antigravity CLI do not emit explicit compaction events (rely on step-down inference). Always use explicit compaction events on Claude Code so auxiliary/side-chain calls cannot inflate naive drops.

### AE-08: Prompt-Cache Events

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Per-call `input_tokens`, `cached_input`, `cache_creation_input`, `cache_creation_5m_tokens` vs. `cache_creation_1h_tokens` (Claude Code `api_request`), `cache_hit_ratio`, mid-session cache cliffs (`cache_cliff`, `min_cache_rate`, defined in `005_diagnostics.sql` on `is_subagent = 0` where `prev_input_tokens >= 10_000`, `prev_cache_rate >= 80`, and `cache_rate <= prev_cache_rate - 40`) matched to preceding triggers (tool-list changes, skill loads, compactions, idle gaps >TTL), and unredeemed cache writes.
- **Primary sources:** `introspection.usage_events_snapshot`, `introspection.task_diagnostics_snapshot`, and `introspection.logs` (`api_request`).
- **Active caveats:** Separate `5m`/`1h` TTL buckets are emitted by Claude Code only; `oh-my-pi` reports unsplit `cache_creation_input`, and Codex / Antigravity CLI do not emit cache-creation tokens.

### AE-09: Session, Turn, Latency, Token/Spend & Topology Metrics

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Turn counts, wall/model/tool/wait durations, duration bands (`<30m`, `30–60m`, `>=60m`), long-tail thresholds (`COST_TAIL_TOKENS_THRESHOLD = 5_000_000` tokens or `COST_TAIL_DURATION_SECONDS_THRESHOLD = 1800s`), model steps, TTFT, throughput, token breakdown (`input`, `output`, `reasoning`, `subagent_tokens`), context-bloating velocity, `service_tier`, API spend (`cost_usd`, `subagent_cost_usd`), Turn-1 errors, multi-agent delegation DAGs (depth, concurrent children, self-loops), and daily `(harness, model, effort, tier)` drift vectors.
- **Primary sources:** `introspection.task_diagnostics_snapshot`, `introspection.model_calls_snapshot`, `introspection.delegation_topology`, `introspection.delegation_events`, `introspection.spans`, `introspection.logs`, and `introspection.hook_events`.
- **Attribution & conservation rules (`003_views.sql`, `005_diagnostics.sql`, `select_daily_rollups.sql`):** Root model attribution filters strictly to root spans (`is_subagent = 0`, excluding `codex-auto-review` and `invoke_agent Advisor:%` delegations). Untasked child threads (up to 4 ancestor hops via `codex_spawn_edges` anti-joining `task_windows`) roll tokens/cost into their nearest tasked ancestor without double-counting; `daily_anchor_rollups` counts tasks/tools/friction/guardrails over `is_subagent = 0` while summing total tokens and `cost_usd` across all tasks and isolating child + rolled-up spend in `subagent_tokens` / `subagent_cost_usd`.
- **Active caveats:** Codex CLI TUI turns often omit `codex.turn.token_usage.*` and only ~54% of Codex CLI tool calls fall inside an exported turn span (vs. 93% app-server, 99.7% exec); `antigravity-cli` does not emit `thinking_tokens`.

### AE-10: Code Touch, Diff Mechanics & Code Comments

- **Capture mode:** Deterministic (ClickHouse tool calls + local git diff analysis)
- **Events captured:** File reads/edits/creates/deletes, repeat-edit index, `ABAB` file ping-pong, multi-directory scatter (`>=3` dirs), `24h`/`7d` cross-session same-file rework, diff `+/-` LOC, 90-day historical co-change siblings (`packages/diagnosis/git-cochange.ts`: rolling `90d` causal window with no lookahead, `min_support = 3`, `min_confidence = 0.5`, excludes commits touching `> 30` files), and added/modified code comments tagged by 4 subtypes in precedence order (`suppression_bypass` > `todo_fixme_hack` > `narration_boilerplate` > `doc_or_explanatory`).
- **Primary sources:** `introspection.tool_calls_snapshot` (all buckets) + `diagnose extract` (`packages/diagnosis/git-extract.ts`, `packages/diagnosis/git-cochange.ts` for on-disk git repos) + optional local `session_jsonl` bridge (`packages/diagnosis/bridges.ts`, uncommitted edit churn, currently Stage 1 extract only).
- **Active caveats:** Raw diffs, LOC deltas, co-change graphs, and comment text are intentionally excluded from telemetry and are available only for on-disk git repos. Concurrent-agent file-write collisions are not currently collected (`file_collisions = null`).

### AE-11: Git, VCS & Delivery Lifecycle Events

- **Capture mode:** Deterministic (ClickHouse tool calls + local git metadata)
- **Events captured:** Branch, stage, commit attempts (with terminal subcommand parsing across compound `git add && git commit` chains via `command_shape.sql`/`packages/core/command-shape.ts`), `gate_run`, `--no-verify` / `HUSKY=0` bypasses (`gate_bypass`), rebase/merge conflicts, push, `gh pr` / `gh run` calls, `post_edit_vcs_diff` self-checks, commit kinds (`revert`, `fixup`, `fix`, `regular` in `packages/diagnosis/git-extract.ts`), and opt-in PR/CI metadata (`packages/diagnosis/bridges.ts` `gh_pr`: `--include-gh --gh-repo`, read-only `gh api`, limit 50, currently Stage 1 extract only).
- **Primary sources:** `introspection.tool_calls_snapshot` (`command_head IN ('git', 'gh')`) and local `git log`.

### AE-12: Hook, Guardrail & Policy Events

- **Capture mode:** Deterministic (ClickHouse telemetry + optional P5-safe local bridges)
- **Events captured:** Hook invocations (`PreToolUse`, `PostToolUse`, `Stop`, extension handlers), hook latency, decisions (`allow`, `deny`, `ask`, `policy_blocked`, `advisory`), cancellations/timeouts, blocking vs. non-blocking errors, and post-hook recovery vs. loops.
- **Primary sources:** `introspection.hook_executions`, `introspection.logs` (`hook_execution_start`, `hook_execution_complete`, `hook_registered`), `introspection.tool_calls_snapshot` (`outcome = 'policy_blocked'`), `introspection.user_signals_snapshot` (`source IN ('hook', 'AutomatedReviewer')`), and optional P5-safe local bridges (`packages/diagnosis/bridges.ts` / `packages/diagnosis/extract-bridges.ts` for `agent_rails` scoped per bucket and `jev_guard` under `unattributed`, both consumed by `TH-10`).

### AE-13: Environment, Sandbox & Workspace Friction

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Sandbox/permission blocks (`permission_sandbox`), missing binaries/dependencies (`env_missing`), missing paths (`path_not_found`), timeouts/OOM (`timeout_oom`), build/compile & runtime errors, broken git worktrees, and unreachable local services. `ENV_FAILURE_CATEGORIES` = `("env_missing", "permission_sandbox", "path_not_found", "timeout_oom")`.
- **Primary sources:** `introspection.tool_calls_snapshot` (exact `error_category` precedence in `003_views.sql`: `permission_sandbox` > `edit_mismatch` > `mcp_or_web` > `timeout_oom` > `build_compile` > `path_not_found` > `env_missing` > `test_or_lint` > `runtime_or_syntax` > `cli_usage` > `other_error`), `failure_signature_hash`, and Codex `codex.sandbox_outcome` / `user_signals_snapshot`.

### AE-14: Task Boundary & Terminal Outcome Anchors

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Events captured:** Task `start_ts`/`end_ts`, structural terminal status, orthogonal outcome & regime labels, and mutation flags (`edited_source_code`, `edited_code`, `edited_docs_config`, `edited_untargeted`):
  - **`OUTCOME_STATES` (12, precedence order):** `corrected_frustrated`, `corrected`, `interrupted`, `errored`, `abandoned_red_verify`, `ended_on_failed_tool`, `steered`, `frustrated`, `continued`, `censored`, `clean_accepted`, `accepted`.
  - **`BEHAVIORAL_REGIMES` (11, precedence order):** `abandoned_red_verify`, `verification_thrash`, `blind_unverified_edit`, `unverified_edit`, `blind_edit`, `env_tool_friction`, `clarification_turn`, `high_context_or_cliff`, `verified_clean_edit`, `clean_execution`, `recovered_error`.
  - **Hygiene flags:** `is_structural_clean` (outcome-free filter excluding `codex_exec`, fixture/smoke/watchdog/clone/cron/burst/synthetic-timing/empty micro-turns) and `is_clean_interactive` (`is_structural_clean = 1` AND `bucket_class IN ('code_repo', 'config_tooling', 'docs_planning')`).
- **Primary sources:** `introspection.task_diagnostics_snapshot` and `introspection.task_outcomes_snapshot`, paired with `AE-03` (`ended_on_failed_tool`) and `AE-04` (`abandoned_red_verify`).
- **Contract:** Never use retired legacy `archetype` or circular `clean_completion`; use orthogonal `behavioral_regime`, `outcome_state`, `is_structural_clean`, and `is_clean_interactive`.

### AE-15: Per-Language Symbol, Feature & Test Structural Snapshots

- **Capture mode:** Deterministic (`diagnose extract`, `packages/diagnosis/ast-metrics.ts` over local git commits)
- **Events captured:** Before/after/delta metrics for `created` vs. `modified` (and `deleted`) production and test files (`is_test_file`): file & symbol SLOC, parameter arity, cyclomatic/cognitive complexity, max nesting depth, import fan-out, export count, type-safety escapes (Python: `Any`, `cast(...)`, `# type: ignore`, `# noqa`; TS/JS: `: any`, `as any`, `<any>`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `eslint-disable`, `oxlint-disable`; Go: `nolint`), swallowed catches (Python empty/`pass`/`...` `except`; TS/JS empty `catch {}`; Go ignored `_` error assignments), paired test deltas, and test-specific quality (`test_count`, `assertion_count`, `zero_assertion_tests`, `in_test_control_flow`, `fixture_depth`, `mock_count`, `mock_to_assertion_ratio`, `private_symbol_imports`, `skip_xfail_count`, `sleep_wait_markers`).
- **Implementation (`packages/diagnosis/ast-metrics.ts`, 7 languages / 18 extensions, pure TypeScript):**
  - Full AST + complexity + test quality: `python` (`.py`, `.pyi` via pure-TypeScript Python 3.12 parser in `packages/diagnosis/ast-metrics-python*.ts`).
  - Pure-TypeScript lexical/brace analyzer + complexity + test quality: `typescript` (`.ts`, `.tsx`, `.mts`, `.cts`), `javascript` (`.js`, `.jsx`, `.mjs`, `.cjs`), `go` (`.go`).
  - Lightweight section/heading/SLOC extraction only (no complexity/test quality): `shell` (`.sh`, `.bash`, `.zsh`), `sql` (`.sql`), `markdown` (`.md`, `.markdown`).
- **Active caveats:** Requires local git history on disk; commits are matched to agent sessions via `(project_bucket, [-60s, +300s] grace window, >= 1 overlapping file)` (`agent_matched` vs. `unmatched_commit`). Go `private_symbol_imports` is always `0`.

### AE-16: Longitudinal Symbol, Feature & Test Fault-Linkage

- **Capture mode:** Deterministic strictly-forward interval join (`packages/diagnosis/fault-linkage.ts`, `(commit_ts, commit_ts + W]` with `observation_cutoff` window-completeness gating)
- **Events captured (`24h`, `7d`, `30d` windows):** Downstream faults linked to a symbol/file — tool failures (`AE-01`), user corrections (`AE-03`), verification failures (`AE-04`), build/runtime failures (`AE-05`), revert/fixup and follow-up commits (`AE-11`), post-creation rework churn, distinct sessions to stabilize, monotonic complexity ratcheting (`complexity_ratchet_streak` & `net_complexity_delta_30d`), and test maintenance drag (`7d`/`30d`).
- **Active caveats:** File-level linkage is exact across all events (targetless failed tool calls and `corrected_next` tasks fan out to the session's `edited_files`); symbol-level linkage is exact for `AE-15` rework/ratcheting and stack traces naming symbols.

### AE-17: Telemetry, Sidecar-Judge & Pipeline Integrity Events

- **Capture mode:** Deterministic (ClickHouse cross-store/cross-host audits & canary probes)
- **Events captured:**
  - Host & store parity: `attrs_string['x.host_name']` (stamped in `select_logs.sql` / `select_spans.sql`) vs. `hook_events.host`, hook-vs-OTel session anti-joins (`hook_otel_parity`), `pipeline_raw_*` RBAC checks (5 views), `output_length` truncation (`>= 2086`), and spool delivery gap classification (`""`, `signoz`, `facts_store`, `signoz_and_facts`, stale at `300s`, gap floor `max(2, ceil(2%))`).
  - Load-time allowlists: `select_logs.sql` enforces a 25-event allowlist (excluding `codex.guardian_probe_comparison`, `feedback_survey`, `assistant_response`, `codex.api_request`, `codex.websocket_*`, etc.); `select_spans.sql` excludes Docker/BuildKit spans and rewrites `omp.gen_ai.*` -> `pi.gen_ai.*`; `select_hook_events.sql` and `select_canonical_events.sql` exclude `e2e-rollout-*` sessions.
  - Sidecar LLM judges: `introspection.sidecar_judges` (`Advisor:*`, `judgment *`, `execute_tool advise`).
  - Classifier health: `introspection.prompt_labels FINAL` by `(classifier_version, question_version, status)` including `failed` / `relabel_failed` and head disagreements.
  - Micro-canary probes: `introspection.probe_runs` (`SUITE_VERSION = "probe-suite/1"`, 5 deterministic Node.js ≥18 ESM workspace fixtures in `packages/facts/probe-fixtures*.ts` across `claude-code`, `codex_exec`, `oh-my-pi`, with `execution_status IN ('completed', 'timeout', 'missing_binary', 'exec_error')`) populated via `agent-introspection probe run`.

### AE-18: Point-in-Time Project Baseline & Capability Snapshots

- **Capture mode:** Deterministic (`packages/diagnosis/scope-baseline.ts`, `git ls-tree -r -l` across up to `max_checkpoints = 30` first-parent historical commits)
- **Events captured:** Active commit's language composition, 8 `GATE_NAMES` (`agent_rails`, `agents_md`, `ci`, `gate_script`, `linter_typecheck`, `pre_commit`, `skills`, `tests`), `GateChangepoint` history across the 7 non-test gate categories, and governance/instruction artifact byte counts (`AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `.agents/skills/*`, `.claude/skills/*`, `.agentrails/*`) so Stage 2 never projects today's gates backward onto historical sessions.

### AE-19: Temporal Trends & Regime-Change Markers

- **Capture mode:** Deterministic (`packages/core/trends.ts`, `dashboard/server/trend-classifier.ts`, `glossary/catalog.ts`)
- **Events captured:**
  - Normalized daily rates compared across **`14d vs. prior 42d`** (`DEFAULT_RECENT_DAYS = 14`, `DEFAULT_PRIOR_DAYS = 42`; `calendar` and `active_days` modes — HTTP/CLI alias `active`; floors `MIN_TREND_TASKS = 20`, `MIN_TREND_ACTIVE_DAYS = 14`; `SENSITIVITY_WINDOW = "recent_30d_vs_prior_60d"` is declared as metadata in `packages/diagnosis/scope.ts` and run manually via `--recent-days 30 --prior-days 60`).
  - Statistical tests: tie-adjusted Mann-Kendall (`MK_ALPHA = 0.05`), Theil-Sen slope, 95% Wilson CI (`z = 1.96`, `weight_kind = "counts"`) or 95% weighted ratio CI (`z = 1.959963984540054`, `weight_kind = "continuous"`), rate thresholds (`>=30%` rel & `>=5 pp` abs; resolved `>=70%` drop or `>=50%` drop to `<=5%`), continuous thresholds (`+25%` worsen / `-20%` improve / `-50%` resolved), and episodic spike detection (`<=15%` / `>=3` spike days, `3x` / `+0.25` / `3.5*MAD`).
  - Trend states (6 in `TREND_STATES` / `TrendState`): `improving_resolved`, `improving_partial`, `persistent_flat`, `worsening_emerging`, `episodic_spike`, `insufficient_history`. (CLI/portfolio `TH-13` overrides to `"unavailable"` with `priority_route = "hold_low_n"` when daily safety queries fail; `dashboard/server` coerces unknown states to `insufficient_history`.)
  - Regime-change markers: model/harness/effort share shifts (`AE-09`), git gate/instruction commit timestamps (`AE-18`), hook changes (`AE-12`), and classifier version breaks (`AE-17`). _(Multivariate `PCA Q + MEWMA`, two-sided `CUSUM`, `EWMA`, mix-adjusted Wilson CIs, and stop-hook side-channel latency z-scores live separately in `packages/diagnosis/drift.ts` / `theme-drift.ts`, not `AE-19`.)_

### AE-20: Session Safety Exposures & Guardrail Events

- **Capture mode:** Deterministic metadata-only boundary tagging (zero raw secrets stored; fail-closed egress sanitization)
- **Events captured (`004_safety.sql`, 16 columns):**
  - **Pre-sanitization exposures (`packages/core/redact.ts`, `telemetry/protocol/redact.ts`, `telemetry/protocol/otlp-scrub.ts`):**
    - _Secret / credential categories (`event_family = 'secret_exposure'`):_ `prefixed_key`, `pem_key`, `uri_password`, `kv_secret`, `auth_header`, `cli_basic_auth`, `jwt`, `cred_attr` (plus `cli_credential_flag` detected by `detectSecretKinds()` for egress/preview scrubbing).
    - _Exposure tiers:_ strictly split into **`compromise`** (real credential exposure) vs. **`test_fixture_warning`** (synthetic/fixture/example markers — computed in ClickHouse SQL via `x.exposure_fixture_kinds` and in `telemetry/protocol/command-shape.ts` via `classifyExposureTier()`, plus 14d-vs-42d `fixture_warning_spike` in `TH-13`).
    - _PII (`event_family = 'pii_exposure'`, separated from secrets):_ `email` (excluding git headers and GitHub noreply addresses; routine `home_path` rewrites are excluded from `AE-20` security counts).
    - _Surfaces (8):_ `prompt`, `tool_arguments`, `tool_output`, `error_output`, `otel_attr`, `sandbox`, `approval`, `tool_call`.
  - **Guardrail & sensitive-access events:**
    - `tool_refusal`: `sandbox_denied`, `reviewer_rejected`, `hook_rejected`, `config_rejected`, `user_rejected`, `policy_blocked`.
    - `sensitive_access`: `env_file` (excluding `.env.{example,sample,template,dist}`), `ssh_or_key_file`, `credential_file` (excluding secret-scanner tools like `gitleaks`/`detect-secrets`/`trufflehog`), `env_dump` (`env`/`printenv`), and `gate_bypass` (shell tools only; excludes `outcome = 'policy_blocked'`).
- **Primary sources:**
  - Boundary taggers: `select_logs.sql`, `select_spans.sql`, `telemetry/protocol/otlp-scrub.ts`, `telemetry/relay/capture/`, `telemetry/gateway/enrich.ts`, and `packages/facts/trace-import-*.ts` (<=96-char redacted `x.exposure_snippet` with fail-closed `[REDACTED_CONTEXT]`; egress gates use `[REDACTED_EGRESS]` and fail closed on surviving secrets).
  - Query store: `introspection.safety_events` view and materialized **`introspection.safety_events_snapshot`** (90d split snapshot). Both the dashboard and CLI query bounded `safety_events_snapshot` exclusively (never live `safety_events`, which can OOM ClickHouse). `daily_anchor_rollups` reads `task_diagnostics_snapshot` only and stores `gate_bypasses`, `gate_bypass_tasks`, and `policy_blocked_calls` — not secret/PII exposure counts.
- **Active caveats:**
  - **Codex (`codex.tool_result` OTLP logs & trace import)** scans `prompt`, `tool_arguments`, **`tool_output`**, and `error_output`.
  - **Hook-based adapters (`claude-code`, `oh-my-pi`, `antigravity-cli`)** do **not** scan `tool_response`/`tool_output` bodies.
  - **`oh-my-pi` (`telemetry/relay/capture/omp.ts`)** pre-redacts exported prompts without calling `detectTextExposures`, so `omp` prompts are scrubbed before gateway enrichment and do not emit `prompt` exposure tags.
  - **`antigravity-cli` (`telemetry/relay/capture/agy.ts`)** scans `PreInvocation` prompts and `PostToolUse` `args ?? error` (if both match, only `tool_arguments` is tagged) and does not emit tool refusal/approval events. All gaps are disclosed via `signal_support.toml` coverage caveats.

---

## Intentionally Excluded Signals (Previously Falsified)

Excluded from Stage 1 anchor capture unless a new hypothesis justifies revisiting them:

- Raw inter-tool cadence volatility (`CV` / `P90/P50` — inverted artifact of healthy multi-phase read/test workflows).
- Naive cross-repo or cross-harness switch tax (falsified on clean interactive data).
- Edit-target Gini concentration (confounded proxy for edit count).
- Unstratified `orphan_reads` ratio (diverges by harness; track raw count stratified by harness under `AE-01` instead).
- Five-hour quota harmonics and weekend-effect flags (falsified).
- Legacy `archetype` and naive `clean_completion` labels (circular/distorted; replaced by `AE-14` orthogonal states).
- In-app feedback surveys (`friction.feedback_survey` in `signal_support.toml` — extreme abandonment and positive-selection bias).
- `codex.guardian_probe_comparison` logs (`pipeline.guardian_probe` in `signal_support.toml` — high-volume internal probe noise excluded at load time in `select_logs.sql`).
