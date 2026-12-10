# Anchor Events

This document defines the deterministic Stage 1 **Anchor Event** taxonomy for empirical analysis of coding-agent telemetry and repository history, paired with live **Data Audit and Capture Notes** verified read-only against ClickHouse (`introspection.*`, covering `2026-08-31` through `2026-12-04`) and local repositories on disk.

## Capture Principles

1. **Project-bucket first (Stage 0 prerequisite):** Every event is attributed to a canonical `project_bucket` before analysis so findings are evaluated against each repository's baseline capabilities and tier rather than pooled indiscriminately.
2. **Neutral deterministic capture:** Stage 1 scripts record factual events and measurements only. They do **not** label events as "faults" or bake thematic opinions into raw capture. Thematic evaluation happens in Stage 2 ([Analysis Themes](./analysis-themes.md)) strictly in order of `Deterministic Process > Jev Action > LLM`.
3. **Isolated semantic layer:** Non-deterministic prompt/text judgments live in a strictly separated, version-tagged Jev layer (`classifier_version`, `question_version`) rather than mixed into deterministic event streams.
4. **Source-of-truth hierarchy:** Prefer materialized `introspection.*_snapshot` views first, fall back to raw `introspection.spans`, `introspection.logs`, and `introspection.hook_events` where views omit fields, and join against local git/AST snapshots for structural code and test quality (`AE-15`, `AE-16`, `AE-18`).

## Live Store Inventory (Audit Baseline)

| Store / Table                             |   Live Rows | Date Span (UTC)          | Notes                                                                                                       |
| ----------------------------------------- | ----------: | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `introspection.spans`                     | `1,296,046` | `2026-08-31..2026-12-04` | All 5 harnesses (`oh-my-pi`, `claude-code`, `codex-app-server`, `codex_exec`, `codex_cli_rs`).              |
| `introspection.logs`                      | `2,231,099` | `2026-08-31..2026-12-04` | All 5 harnesses; includes `hook_execution_complete`, `compaction`, `api_request`, `codex.tool_result`, etc. |
| `introspection.hook_events`               |   `667,651` | `2026-09-30..2026-12-04` | `claude-code` + `omp` across hosts `CDHVC2HW3L`, `HJ24MJL4P6`, `omarchy`, and blank host.                   |
| `introspection.tool_calls_snapshot`       |   `424,947` | `2026-09-13..2026-12-04` | Unified tool call view across all 5 harnesses (`464,525` live view rows).                                   |
| `introspection.model_calls_snapshot`      |   `347,644` | `2026-09-13..2026-12-04` | Unified model calls with TTFT, duration, outcome, and error class.                                          |
| `introspection.usage_events_snapshot`     |   `341,212` | `2026-09-13..2026-12-04` | Per-call token & cache accounting (`history` + `recent`).                                                   |
| `introspection.task_diagnostics_snapshot` |    `12,261` | `2026-09-10..2026-12-04` | Task-level rollups across all 5 harnesses.                                                                  |
| `introspection.prompt_labels`             |    `13,779` | `2026-09-30..2026-12-04` | `13,451` labelled, `328` failed (Oct 12–14); **100% `classifier_version = 1` live** (`0` v2 rows yet).      |
| `introspection.probe_runs`                |         `0` | —                        | Schema ready for synthetic canary probes (`AE-17`); no runs ingested yet.                                   |

## Universal Keys Attached to Every Anchor Event

Every captured anchor record carries three key groups:

- **Project attribution (Stage 0)**
  - `project_bucket`: canonical repository/project identifier inferred deterministically from `workdir`, `cwd`, `x.workdir`, `targets`, and `repo_key` (normalizing worktrees, subdirectories, and NUC `pr-lander` paths into one canonical project ID, plus explicit `eval:*`, `bot:*`, `system:*`, `scratch:*`, and `unattributed` classes).
  - _Audit note (Stage 0 reliability):_ Raw `task_diagnostics_snapshot.repo_key` covers only `51.8%` (`6,347 / 12,261`) of tasks (`5.2%` on `codex_exec`, `34.0%` on `codex-app-server`) and splits worktrees/subdirs into noise keys (`.agents`, `.`, `dashboard`, `raidar-reboot-impl`).
  - _Recovered coverage:_ Combining `tool_calls_snapshot.workdir` + `targets`, `hook_events.attrs_string['workdir']`, `logs.attrs_string['x.workdir']`, and the Codex `spans` bridge (`trace_id` joining `attrs_string['thread.id']` to `attrs_string['cwd']`, `7,119` pairs / `3,315` unique Codex sessions) raises attribution to **`82.4%` (`10,109 / 12,261`) overall**, **`99.3%–100.0%` on Codex**, and **`100.0%` of all source-edit (`935 / 935`) and verification (`12,284 / 12,284`) tasks**. All `2,152` remaining unattributed tasks have `0` source edits and `0` verification calls.
  - `project_tier` and `project_baseline`: bucket class (`code_repo`, `config_tooling`, `docs_planning`, `eval_sandbox`, `automated_bot`, `system_memory`, `personal_chat`, `scratch_tmp`), language stack, and point-in-time configured gates (`AE-18`).
- **Session, temporal, and execution identity**
  - `session_id`, `root_session_id`, `trace_id`, `turn_id`, `timestamp_utc`, `event_date_utc`, `iso_week`, `host_name`.
  - `harness`, `harness_version`, `model`, `response_model`, `reasoning_effort`, `service_tier`.
  - `actor_role` (`root` vs. `subagent` + `nesting_depth`).
  - `is_automated`: structural flag separating automated/cron/batch/eval runs (`codex_exec`, `bot:*`, `eval:*`, `system:*`, `is_clean_interactive = 0`) from interactive human sessions.
  - `regime_markers`: point-in-time links to active model/harness/verifier/instruction regimes (`AE-18`, `AE-19`) so every anchor can be placed before or after known changes.
- **Provenance and auditability**
  - `source_store` (`introspection_facts`, `otel_raw`, `local_jsonl`, `git_history`, `static_ast`), `extractor_version`.

---

## Anchor Event Families

### AE-01: Tool Executions and Failures (Built-in, CLI, and MCP)

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (High coverage; 2 field-level parity gaps)**
- **Events captured:**
  - Every tool invocation and outcome (`succeeded`, `failed`, `policy_blocked`, `aborted`) across built-in file tools, shell/bash, git/`gh`, web search/fetch, browser/computer-use, and external MCP servers/tools.
  - Failure subtype (`error_category`, `failure_class`, `failure_signature`, `failure_signature_hash`), shell compound complexity (`segments`), payload size (`arguments_length`, `output_length`), mechanical retry/fallback sequences (repeat-target retries, edit-mismatch workarounds, exact-args duplicate re-reads via `arguments_hash`, orphan reads), `<60s` error bursts, 2-step error cascades, recurring "Groundhog Day" error signature hashes, and `lsp` / `todo` tool calls.
- **Reliable capture method:**
  - Primary source: `introspection.tool_calls_snapshot` (`424,947` rows across all 5 harnesses) using `tool`, `tool_family`, `action_kind`, `outcome`, `exit_code`, `duration_ms`, `command_head`, `command_sub`, `targets`, `arguments_hash`, `arguments_length`, `segments`, `output_length`, `failure_signature`, `failure_signature_hash`, `error_category`, `mcp_server_name`.
  - MCP enrichment: join `introspection.logs` where `event_name = 'mcp_server_connection'` (`1,766` CC/OMP rows with `status`, `transport_type`, `server_scope`, `duration_ms`, `error_code`) and `attrs_string['mcp_server.name']` / `attrs_string['mcp_tool.name']` (`153` CC rows) plus `codex*` `mcp_server` (`3,288` rows in `tool_calls_snapshot`).
  - Sequences (repeat retries, `arguments_hash` exact re-reads, `<60s` bursts, 2-step cascades, edit-mismatch workarounds, and **failure recovery cost** — wall time and model tokens between a failure and the next successful call in the same task so harmless self-recovering misses never outrank task-derailing failures): deterministic SQL window functions (`lagInFrame` / `leadInFrame` / `count() OVER`) partitioned by `(harness, session_id)` ordered by `ts`.
- **Known gaps and caveats:**
  - `output_length` is `100%` populated on Codex (`66,175` rows) but capped at a `2,086 B` preview ceiling, and `0%` populated in `tool_calls_snapshot` on `claude-code` and `oh-my-pi` (requires reading raw span/log payload attributes or adding a hook byte-length counter).
  - `error_category` currently dumps `8,368` failures into `other_error` and misclassifies part of `env_missing` / `cli_usage`; deterministic extraction should key off `failure_signature_hash` and `failure_signature` regexes rather than trusting `error_category` alone.
  - Compound `git add && git commit` currently reports `command_sub = 'add'` in `command_shape.sql`; parse terminal mutating subcommand when `segments > 1`.

### AE-02: Provider and Model API Failures

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Full for transport/HTTP; partial for malformed tool JSON)**
- **Events captured:**
  - HTTP `4xx`/`5xx`, rate limits (`429`), overload/service-unavailable, stream disconnects, request retries/exhaustion, empty/truncated completions, abnormal TTFT/latency spikes, and malformed tool-call JSON / invalid tool names.
- **Reliable capture method:**
  - Primary sources: `introspection.model_calls_snapshot` (`347,644` rows: `outcome`, `error_class` including `http_429`, `http_403`, `http_401`, `stream_disconnect`, `aborted`, `MissingApiKeyError`, plus `ttft_seconds`, `duration_seconds`, `attempt`, `stream_disconnect`) and `introspection.model_call_attempts_snapshot` (`69,162` rows: `try_run_sampling_request`, `run_sampling_request`, `api_error`, `api_retries_exhausted`).
  - Supplemental raw logs: `introspection.logs` where `event_name IN ('api_error', 'internal_error')` (`75` CC rows) and `introspection.spans` `attrs_string['gen_ai.response.finish_reasons']` / `attrs_string['stop_reason']` (`403,503` rows on CC + OMP) plus `hook_events` `event_type = 'retry'` (`1,133` OMP rows).
- **Known gaps and caveats:**
  - Malformed tool-call JSON emitted by models is not tagged as a distinct `error_class` in `model_calls_snapshot`; capture deterministically via `tool_calls_snapshot` schema/argument error signatures (`failure_signature`) until harnesses emit an explicit schema-error counter.

### AE-03: User Interaction and Friction Signals

- **Capture mode:** Deterministic interaction stream + separate versioned Jev classifier layer
- **Audit status:** **Available (Deterministic complete except CC terminal interrupts; Jev layer live on v1, v2 ready for backfill)**
- **Events captured:**
  - _Deterministic:_ Explicit user interrupts/cancels/aborts, mid-turn steering vs. post-turn follow-ups, human reply latency, opening/follow-up prompt character length, permission approvals/denials (`user_rejected_tool`), silent walk-aways (`ended_on_failed_tool`, `abandoned_red_verify`), session-reboot "do-over" pairs (`<60m` overlapping files), multi-session root-only human concurrency (`±5m`), time of day / continuous work-bout duration / time since prior hard fail, and talk-to-action verbosity (`output_tokens / tool_calls`).
  - _Versioned Jev layer:_ `task_type`, `correction`, `correction_kind`, `sentiment`, plus v2 dimensions (`proactive_gap`, `handoff_intent`, `handoff_any_fits`, `prompt_specificity`, `complexity`, `rework_severity`) and friction target attribution (`assistant` vs. `environment/tooling/other`).
- **Reliable capture method:**
  - Deterministic stream: `introspection.user_signals_snapshot` (`162,770` rows: `prompt`, `interrupt`, `steer`, `tool_decision` with `source IN ('user_reject', 'user_abort', 'user_temporary')`), `introspection.hook_events` (`prompt_submitted`, `steer`, `approval`, `turn_stop`), and `introspection.task_diagnostics_snapshot` (`interrupted`, `steered`, `prompt_length`, `abandoned_red_verify`, `output_tokens`, `tool_calls`).
  - Silent walk-aways (`ended_on_failed_tool`): deterministic SQL join checking whether the final tool call of the final turn in a session had `outcome != 'succeeded'`.
  - Session-reboot "do-over" pairs, multi-session concurrency (`±5m` excluding subagents), and work-bout/contagion timers: deterministic SQL window/interval joins on `task_diagnostics_snapshot` (`start_ts`, `end_ts`, `project_bucket`) and `tool_calls_snapshot.targets`.
  - Jev semantic layer: `introspection.prompt_labels FINAL` joined directly into `introspection.task_diagnostics_snapshot`.
- **Known gaps and caveats:**
  - All `13,779` live `prompt_labels` rows are `classifier_version = 1` (`0` v2 rows live yet; `639 / 1,095` `correction >= 0.5` rows have `correction_kind = 'none'`, `latency_ms = 0`, and `328` failed Oct 12–14). Run `relabel_below_version=2` via `classify.py` (Jev v2) to populate v2 fields and `question_version`.
  - Target attribution (`assistant` vs. `env/other`) is not yet a column in `prompt_labels` v2 (`classify.py`) — add as a dedicated Jev Noul/Choice question when running v2 relabeling.
  - Claude Code terminal interrupts are under-reported in OTel (`user_signals` has `228` OMP interrupts, `28` Codex, `0` CC terminal interrupts); cross-check with `hook_events` `tool_failure` (`attrs_number['interrupted'] = 1`).

### AE-04: Verification Runs, Outcomes, Timing, and Test Execution

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Full for run/outcome/timing/duration/flakes; T2/T3 combined in `integration_e2e`)**
- **Events captured:**
  - Every verification run and outcome (`succeeded`, `failed`, `aborted`) by tier (`lint_format`, `typecheck`, `unit_test`, `integration_e2e`, `ci_remote`, `pre_commit`), timing relative to last source edit (`fresh`, `stale`, `pre_commit_only`, `ci_only`, `none`), per-run `duration_ms`, red-to-green zero-edit flakes, and test-file edits immediately following a test failure.
- **Reliable capture method:**
  - Primary sources: `introspection.tool_calls_snapshot` (`12,284` `action_kind = 'verify'` calls; `verification_kinds` populated across all 5 harnesses: `unit_test` `7,181`, `lint_format` `4,037`, `typecheck` `1,779`, `ci_remote` `999`, `integration_e2e` `255`), `gate_run` (`1,089` rows), `duration_ms`, and `introspection.task_diagnostics_snapshot` (`verify_depth`, `verified_after_last_edit`, `last_verify_passed`, `abandoned_red_verify`, `test_file_edited`).
  - Flake detection: deterministic SQL window over `tool_calls_snapshot` (`action_kind = 'verify'`) finding consecutive runs with identical `arguments_hash` / `command_head` flipping `failed -> succeeded` with `0` `mutate_edit` calls between them.
  - Test-integrity edit anchor: deterministic SQL check for `mutate_edit` on test paths (`match(target, '(?i)(test|spec)')`) occurring within `N` steps after a failed `verify` call, paired with `AE-15` AST diff on that test file (skip markers added, assertions removed, mocks added).
- **Known gaps and caveats:**
  - `verification_kinds` currently groups T2 and T3 together under `integration_e2e`; refine deterministically in `command_shape.sql` / extraction script by runner flags (e.g., `playwright` / `e2e` / `t3` vs. `t2` / `integration` / `component`).
  - Pre-commit hook runs invoked inside `git commit` are captured via `gate_run = 1` / `command_sub = 'commit'` when commit hooks fire, but raw `git add && git commit` compound shells mask part of commit-time failures until `command_shape` parses terminal subcommands.

### AE-05: Build, Compile, and Runtime / App Failures

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Partial (Shell/build/runtime captured; browser console errors not ingested)**
- **Events captured:**
  - Build/transpile/bundle failures, static typecheck compile errors, dev-server startup crashes, port/binding conflicts, DB migration errors, and runtime exceptions/stack traces during in-flight execution.
- **Reliable capture method:**
  - `introspection.tool_calls_snapshot` where `outcome = 'failed'` and (`error_category = 'runtime_or_syntax'` [`996` rows], `has(verification_kinds, 'typecheck')` [`113` fails], or `command_head` in build/runtime runners like `tsc`, `vite`, `bun`, `cargo`, `go`, `uv`, `python`, `docker`, `alembic` with `failure_signature` matching stack traces, port-in-use, or build exit codes).
- **Known gaps and caveats:**
  - `failure_signature` is truncated and redacted; stack-trace file/line pointers are partially available in `failure_signature` (`other_error` holds `8,368` unclassified failures that need deterministic build/runtime regex classification).
  - Browser console errors and failed HTTP requests from embedded/headless browser checks are not currently emitted to OTel; treat as an instrumentation gap unless parsed from Playwright/browser tool output.

### AE-06: Behavior and Instruction Loads

- **Capture mode:** Deterministic (ClickHouse telemetry + local file sizing)
- **Audit status:** **Available (Strong across all 5 harnesses for reads/activations; system-prompt byte sizes CC-only)**
- **Events captured:**
  - Explicit skill activations, plugin loads, `SKILL.md` / `AGENTS.md` / `CLAUDE.md` / rule file reads, hook-injected context character counts, load timing (`session_start` vs. `mid_turn`), and repeat post-compaction loads.
- **Reliable capture method:**
  - Explicit telemetry events in `introspection.logs`: `skill_activated` (`434` CC rows with `skill.name`, `skill.source`, `invocation_trigger`), `codex.skill_invocation` (`389` Codex rows with `skill.name`, `skill.scope`, `skill.invocation_type`), `plugin_loaded` (`7,073` CC/OMP rows), `hook_execution_complete` (`322,784` CC rows with `additional_context_chars`, `system_message_chars`, `initial_user_message_chars`, `stdout_chars`), and `attrs_string['skill']` (`605` OMP rows).
  - File-read tracking across **all 5 harnesses**: `introspection.tool_calls_snapshot` where `action_kind = 'explore_read'` and `targets` matches `(?i)(SKILL|AGENTS|CLAUDE)\.md$` or `/references/.*\.md$` (`7,863` instruction reads: `2,509` CC, `2,135` `codex_exec`, `1,859` OMP, `1,109` `codex-app-server`, `251` `codex_cli_rs`).
  - Footprint sizing: join target path to local file byte/token size on disk (for on-disk repos/skills) + `additional_context_chars` from `hook_execution_complete`.
- **Known gaps and caveats:**
  - Auto-loaded root `AGENTS.md` / `CLAUDE.md` injected silently into the initial system prompt at session start (without an explicit `Read` tool call) is not emitted as a separate load event on OMP/Codex; infer baseline auto-load deterministically from `AE-18` (whether `AGENTS.md`/`CLAUDE.md` existed in that `project_bucket` at session timestamp).

### AE-07: Compaction and Context-Reset Events

- **Capture mode:** Deterministic (explicit log events + deterministic token step-down detector)
- **Audit status:** **Available (Explicit on Claude Code; deterministically inferred on OMP and Codex)**
- **Events captured:**
  - Timestamp, trigger (`auto` vs. `manual`), context tokens before and after compaction, compaction sequence index (`1st`, `2nd`, `3rd+`), and post-compaction re-reads of source or instruction files.
- **Reliable capture method:**
  - Claude Code (exact): `introspection.logs` where `event_name = 'compaction'` (`75` events carrying exact `pre_tokens`, `post_tokens`, `trigger`, `duration_ms`, `success`, `precompute_reuse`).
  - All harnesses including OMP and Codex (deterministic step-down detector): SQL `lagInFrame` over `introspection.usage_events_snapshot` (`is_subagent = 0`), flagging consecutive model calls in the same `(harness, session_id)` where `prev_ctx >= 40_000` and `ctx < prev_ctx * 0.65` and `(prev_ctx - ctx) >= 25_000` (`ctx = input_tokens + cached_input + coalesce(cache_creation_input, 0)`). Live audit detects `935` drops across `111` OMP sessions, `208` across `70` `codex-app-server` sessions, `38` across `27` `codex_exec` sessions, and `28` across `23` `codex_cli_rs` sessions.
  - Note for Claude Code: always prefer explicit `event_name = 'compaction'` over the `usage_events` step-down detector because CC interleaves auxiliary/side-chain calls under the same `session_id` (which inflates naive token drops if ungrouped by agent/chain).
  - Post-compaction re-reads: deterministic join of `tool_calls_snapshot` (`action_kind = 'explore_read'`) within `10` steps after compaction matching previously read `targets` in the same session.
- **Known gaps and caveats:**
  - OMP and Codex do not emit an explicit `compaction` event with `trigger` (`auto` vs. `manual`) or `duration_ms`; Codex logs only the static `auto_compact_token_limit` threshold (`4,508` rows). Adding an explicit compaction hook/event in OMP and Codex is a clean future parity improvement.

### AE-08: Prompt-Cache Events

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Full token/cache metrics across all 5 harnesses; 5m vs. 1h TTL split CC-only)**
- **Events captured:**
  - Per call: `input_tokens`, `cached_input` (hits), `cache_creation_input` (writes), `cache_creation_5m_tokens` vs. `cache_creation_1h_tokens`, `cache_hit_ratio`, mid-session cache cliffs paired with candidate triggers (tool-list changes, skill loads, compaction, idle gap `> 5m` / `> 60m`), and unredeemed cache writes (write followed by `0` subsequent hits before TTL expiry).
- **Reliable capture method:**
  - Primary source: `introspection.usage_events_snapshot` (`341,212` rows across all 5 harnesses) and `introspection.task_diagnostics_snapshot` (`min_cache_rate`, `cache_cliff`).
  - TTL split (`5m` vs. `1h`): `introspection.logs` for `claude-code` (`event_name = 'api_request'`, `80,191` rows with `attrs_number['cache_creation_5m_tokens']` and `attrs_number['cache_creation_1h_tokens']`).
  - Cache-cliff trigger attribution & unredeemed-write calculation: deterministic SQL `lagInFrame` / `leadInFrame` over `usage_events_snapshot` joined to `AE-06` (instruction/skill loads), `AE-07` (compactions), and inter-call timestamp deltas (`dateDiff('second', prev_ts, ts)`).
- **Known gaps and caveats:**
  - `oh-my-pi` and Codex report aggregate `cache_write_tokens` without separate `5m`/`1h` TTL buckets; OMP TTL tier must be inferred from model/surface config or added to OTel attributes.

### AE-09: Session, Turn, Latency, Spend, and Topology Metrics

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Full; requires trace-level USD rollup and root-only model attribution)**
- **Events captured:**
  - Per turn and rolled up per root session/trace: turn count, wall-clock duration, active/model/tool/wait time, duration bands (`<30m`, `30–60m`, `>=60m`), model steps, TTFT, per-step duration, output tokens/sec, token breakdown (`input`, `output`, `reasoning`), context-bloating velocity (`delta_input / step`), `service_tier` (`standard` vs. `priority`), USD cost, Turn-1 cold-start errors, multi-agent delegation topology (spawns, `parent_span_id` edges, max concurrent helpers, nesting depth, `handoff task -> task` self-loops), and daily `(harness, model, effort, tier)` drift vectors.
- **Reliable capture method:**
  - Task & turn rollups: `introspection.task_diagnostics_snapshot` (`duration_seconds`, `model_time_s`, `tool_time_s`, `wait_time_s`, `model_steps`, `delegations`, `output_tokens`, `reasoning_tokens`, `cost_usd`, `turn_index`).
  - Latency & TTFT: `introspection.model_calls_snapshot` (`duration_seconds`, `ttft_seconds` populated on `93%+` of succeeded calls) and `introspection.logs` `codex.turn_ttft` (`8,140` rows) + `codex.startup_phase` (`46,045` rows).
  - Billing/service tier: `introspection.spans` `attrs_string['openai.request.service_tier']` (`40,739` OMP rows), `introspection.logs` `attrs_string['service_tier']` (`45,361` Codex rows), and `attrs_string['speed']` (`144,821` CC rows).
  - Trace-level USD rollup & topology graph: walk `introspection.spans` (`trace_id`, `span_id`, `parent_span_id`, `name` matching `invoke_agent *` / `handoff *` / `subagent_completed`), `hook_events` (`subagent_start`), and `logs` (`codex.agent_communication`, `parent.conversation.id`), summing `pi.gen_ai.cost.estimated_usd` / `cost_usd` across the full `trace_id` tree.
- **Known gaps and caveats:**
  - `task_diagnostics_snapshot.cost_usd` currently misses descendant subagent spend occurring outside strict root task windows (`~67%` of total logged spend); always compute true trace-level spend from `spans` + `logs` grouped by `trace_id` / `root_session_id`.
  - Root model attribution in views using `topK(1)(model)` can bleed subagent models into root tasks; filter strictly to `is_subagent = 0` (`parent_span_id = ''` or root span) when attributing root model and effort.

### AE-10: Code Touch, Diff Mechanics, and Code Comments

- **Capture mode:** Deterministic (ClickHouse tool calls + local git diff analysis)
- **Audit status:** **Partial in Telemetry / Full via Local Git Join (for on-disk repos)**
- **Events captured:**
  - Files read/edited/created/deleted, repeat-edit index (`1st` vs. `2nd+`), `ABAB` file ping-pong sequences, uncoupled multi-directory scatter (`>=3` dirs), concurrent file-write collisions, `24h`/`7d` same-file rework across independent sessions, on-disk file LOC, lines added/removed, co-change "forgotten sibling" omissions, and code comment additions/edits/deletions tagged by subtype (`doc_or_explanatory`, `todo_fixme_hack`, `suppression_bypass`, `narration_boilerplate`).
- **Reliable capture method:**
  - Telemetry-only (all buckets): `introspection.tool_calls_snapshot` (`action_kind IN ('explore_read', 'mutate_edit')`, `targets`, `ts`, `session_id`, `root_session_id`) gives exact file touch sequences, repeat-edit index, `ABAB` ping-pong, multi-directory scatter, concurrent overlapping writes, and `24h`/`7d` cross-session same-file rework.
  - Diff lines, file LOC, co-change graph, and comment anchors (on-disk git repos — `15+` active buckets): deterministic Python script walking local git commits matched by `(project_bucket, timestamp window, edited file paths)` to compute file LOC, diff `+/-` lines, historical 90-day co-change sibling graph, and deterministic regex/AST extraction of every added/modified comment line (`eslint-disable`, `noqa`, `type: ignore`, `@ts-ignore`, `nolint`, `TODO`/`FIXME`/`HACK`, docstrings, inline comments).
- **Known gaps and caveats:**
  - Telemetry does **not** store raw edit diffs, line counts added/removed, or comment text (by design for privacy/size). Therefore LOC deltas, co-change graphs, and code comments are deterministically extractable **only** for repos with git history on disk (or cloned locally), not for archived/deleted repos (`enaible`, `eval:*`).
  - Uncommitted in-session edits that are reverted or overwritten before committing are invisible to git-commit history unless read from local harness session JSONLs.

### AE-11: Git, VCS, and Delivery Lifecycle Events

- **Capture mode:** Deterministic (ClickHouse tool calls + git/GitHub CLI metadata)
- **Audit status:** **Available (Local git/gh CLI calls full; remote PR review comments require GitHub API enrichment)**
- **Events captured:**
  - Branch create/switch, staging, commit attempts (pass/fail), pre-commit runs and `--no-verify` bypasses (`gate_bypass`), rebase/merge conflicts, push, `gh pr` / `gh run` calls, `post_edit_vcs_diff` self-checks (`git diff` / `git status` after edits), and revert/fixup commits.
- **Reliable capture method:**
  - `introspection.tool_calls_snapshot` where `command_head IN ('git', 'gh')` (`17,000+` calls: `git diff` `5,122`, `git status` `2,937`, `git add` `1,516`, `gh pr` `1,347`, `git push` `410+`, `git commit` `290+`, `gh run` `221+`), `gate_run` (`1,089`), and `gate_bypass` (`415`).
  - `post_edit_vcs_diff`: deterministic SQL window checking whether a `git diff` or `git status` call occurs after the last `mutate_edit` in a turn/task.
  - Revert and fixup commits (on-disk repos): deterministic local `git log` scan matching `Revert "..."`, `fixup!`, or same-file commits within `24h`/`7d`.
- **Known gaps and caveats:**
  - Compound `git add && git commit` hides commit outcomes under `command_sub = 'add'`; extract terminal git subcommand deterministically when `segments > 1`.
  - Human PR review comments and remote CI check-run details not queried via `gh` require an optional read-only GitHub API sync per repo (`gh api`).

### AE-12: Hook, Guardrail, and Policy Events

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Rich on Claude Code; partial on OMP; sparse on Codex)**
- **Events captured:**
  - Every hook invocation (`PreToolUse`, `PostToolUse`, `Stop`, extension handlers): hook name, latency (`ms`), decision (`allow`, `deny`, `ask`, `force_ask`, `policy_blocked`, `advisory`), cancellations/timeouts, blocking vs. non-blocking errors, and post-hook recovery vs. loop.
- **Reliable capture method:**
  - Claude Code: `introspection.logs` where `event_name IN ('hook_execution_start', 'hook_execution_complete', 'hook_registered')` (`669,692` rows with `hook_event`, `hook_name`, `hook_source`, `total_duration_ms`, `num_hooks`, `num_success`, `num_blocking`, `num_non_blocking_error`, `num_cancelled`, `safe_mode`), plus `user_signals_snapshot` (`source = 'hook'`, `123` rows).
  - Oh My Pi: `introspection.tool_calls_snapshot` (`outcome = 'policy_blocked'`, `2,024` rows) and `introspection.hook_events` (`producer = 'omp'`, `273,404` rows).
  - Codex: `introspection.user_signals_snapshot` (`source = 'AutomatedReviewer'`, `579` rows).
- **Known gaps and caveats:**
  - Exact rule IDs triggered inside `agent-rails` hooks and `jev-guard` shadow/blocking decisions live in local stores (`agent-rails` SQLite/logs and `~/.omp/agent/jev-audit/<policy>/<YYYY-MM-DD>.jsonl` + `labels.jsonl`) rather than ClickHouse; optionally join as metadata-only bridges in Diagnosis v2 (`W3`).

### AE-13: Environment, Sandbox, and Workspace Friction

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Good coverage; needs cleaner regex taxonomy over `failure_signature`)**
- **Events captured:**
  - Sandbox and permission blocks (`EPERM`, network blocked, outside-workspace access), missing binaries/env vars/secrets, package-cache/lockfile errors (`uv`, `bun`, `npm`), broken git worktrees, and unreachable local services (Docker, ClickHouse, ports).
- **Reliable capture method:**
  - `introspection.tool_calls_snapshot` where `error_category IN ('permission_sandbox', 'env_missing', 'path_not_found', 'timeout_oom')` (`5,374` rows), plus deterministic regex classification over `failure_signature` (`EPERM`, `Operation not permitted`, `ModuleNotFoundError`, `command not found`, `Connection refused`, `worktree`, `lockfile`).
  - Codex sandbox outcomes: `introspection.logs` where `event_name = 'codex.sandbox_outcome'` (`573` rows) and `introspection.user_signals_snapshot` (`signal = 'sandbox_outcome'`, `318` rows).
- **Known gaps and caveats:**
  - Over half of current `env_missing` rows in `003_views.sql` are actually `path_not_found`; Stage 1 capture scripts should classify directly from `failure_signature` / `failure_signature_hash` rather than relying on the legacy `error_category` mapping.

### AE-14: Task Boundary and Terminal Outcome Anchors

- **Capture mode:** Deterministic (ClickHouse telemetry)
- **Audit status:** **Available (Full across all 5 harnesses)**
- **Events captured:**
  - Clean task `start_ts` / `end_ts`, structural terminal status (`is_structural_clean`, `errored`, `interrupted`, `steered`, `outcome_state`, `behavioral_regime`), interactive vs. automated flag (`is_clean_interactive`), and source-mutation flags (`edited_source_code`, `edited_code`, `edited_docs_config`, `edited_untargeted`).
- **Reliable capture method:**
  - `introspection.task_diagnostics_snapshot` (`12,261` tasks) and `introspection.task_outcomes_snapshot`.
  - Pair with `AE-03` silent walk-away (`ended_on_failed_tool`) and `AE-04` (`abandoned_red_verify`) to catch unlabelled terminal failures.
- **Known gaps and caveats:**
  - Do **not** use legacy `archetype` or naive `clean_completion` (known post-hoc outcome circularity and `quick_follow_up` distortion); use orthogonal `behavioral_regime` + `outcome_state` + `is_structural_clean` + `is_clean_interactive`.

### AE-15: Per-Language Symbol, Feature, and Test Structural Snapshots

- **Capture mode:** Deterministic (per-language AST / static analysis over local git commits)
- **Audit status:** **Local Git + AST Required (Ready for all 15+ active on-disk git repos; zero AST fields in ClickHouse telemetry)**
- **Events captured:**
  - _Production and test files (`is_test_file = true/false`):_ `language`, `file_path`, `symbol_kind`, `qualified_name`, `change_type` (`created`, `modified`, `extracted_split`, `renamed`, `deleted`), `origin_session_id`.
  - _Size & complexity (before, after, delta — or initial v1):_ file SLOC, symbol SLOC, class method/field count, parameter arity, public exports, cyclomatic complexity, cognitive complexity, max nesting depth, branch/return density.
  - _Coupling, duplication, shortcuts:_ import fan-out/fan-in, layer violations (e.g., `checks/architecture.py` where present), near-duplicate blocks, dead/unused exports, type-safety escapes (`any`, `type: ignore`, `@ts-ignore`, `noqa`, `unsafe`), swallowed catches (`except Exception: pass`, empty `catch {}`), public signature churn, blast radius, and paired test delta.
  - _Test-specific complexity (`is_test_file = true`):_ control flow inside test bodies (`if`/`for`/`while`/`try`), fixture/setup depth, mock/stub/patch count, **mock-to-assertion ratio**, private-symbol imports, assertion count/density (flagging zero-assertion or vacuous smoke tests), inline snapshot size, and non-determinism markers (`sleep`, `setTimeout`, real clock/port/network).
- **Reliable capture method:**
  - Deterministic offline Stage 1 extractor per local git repo (`project_bucket` with `has_vcs = true`):
    1. Walk commits in the study window (`git log`), matching commits to telemetry sessions by `(project_bucket, commit_ts window, edited file paths from AE-10)`.
    2. For each touched file `(parent_blob, commit_blob)`, parse before/after ASTs using deterministic per-language analyzers:
       - **Python** (`factory-x-loops`, `agent-introspection`, `financial-planner`, `enaible-analyzers`, `slop-code-bench`, `agent-rails`, `pr-lander`, `ci-gate`, `raidar`, `scout`): stdlib `ast` + `radon` / `ruff` complexity & lint-bypass checks.
       - **TypeScript / JavaScript** (`game-system`, `agent-introspection`, `agent-rails`, `raidar`, `oh-my-pi-config`): `oxc` / TypeScript compiler API / Tree-sitter.
       - **Go** (`scout`): `go/parser` + `go/ast` (`gocyclo` / cognitive complexity).
       - **Shell / SQL / Markdown**: lightweight line/function/section counters.
    3. Emit normalized per-symbol before/after JSONL/Parquet rows keyed by `(project_bucket, commit_sha, session_id, file_path, qualified_name)`.
- **Known gaps and caveats:**
  - Unavailable for repos not present on disk (`enaible`, `agent-observability`, `eval:*`).
  - Commit-to-session linkage is deterministic within tight `(repo, timestamp, file-overlap)` windows, but manual human commits mixed with agent commits should be tagged `commit_author_mode` (`agent_matched` vs. `unmatched_commit`) using telemetry edit overlap rather than guessed from git author email (since agents commit under the user's git identity).

### AE-16: Longitudinal Symbol, Feature, and Test Fault-Linkage

- **Capture mode:** Deterministic longitudinal join (`AE-15` × `AE-01`/`AE-03`/`AE-04`/`AE-05`/`AE-11` forward in time)
- **Audit status:** **Derived Deterministically (Ready wherever `AE-15` + telemetry exist)**
- **Events captured (`24h`, `7d`, `30d` windows):**
  - Downstream faults linked to a symbol/file: compile/build failures (`AE-05`), runtime stack traces (`AE-05`), failing tests (`AE-04`), patch mismatches (`AE-01`), user corrections on sessions editing that file (`AE-03`), revert/fixup commits (`AE-11`).
  - Post-creation rework and churn (gross vs. net SLOC rewritten, distinct sessions to stabilize), monotonic complexity ratcheting across consecutive commits/sessions, test maintenance drag (test files rewritten per production symbol refactor), and provenance (`model`, `reasoning_effort`, `harness`, `post_compaction`, `created` vs. `modified_legacy`).
- **Reliable capture method:**
  - Pure deterministic SQL/Python forward interval join keying `AE-15` `(project_bucket, file_path, qualified_name, commit_ts)` against subsequent `AE-01`/`AE-03`/`AE-04`/`AE-05`/`AE-10`/`AE-11`/`AE-15` events in the same `project_bucket` over `(commit_ts, commit_ts + 24h / 7d / 30d]`.
- **Known gaps and caveats:**
  - File-level linkage is exact across all events; symbol-level linkage is exact for `AE-15` rework/ratcheting and stack traces naming symbols, and file-scoped (with line-range intersection where available) for edit mismatches and test failures.

### AE-17: Telemetry, Sidecar-Judge, and Pipeline Integrity Events

- **Capture mode:** Deterministic (ClickHouse cross-store/cross-host audits)
- **Audit status:** **Available (Full for host/store parity & sidecar judges; `probe_runs` empty)**
- **Events captured:**
  - Cross-host and cross-store parity gaps (missing `host.name`, hook-only sessions absent from OTel, Codex `2,086 B` output truncation, unattributed subagent spend outside task windows, subagent model bleed).
  - Internal/sidecar background LLM judge invocations (model, latency, USD cost, fire/intervention rate).
  - Semantic classifier health (`classifier_version`, `question_version`, failed label runs, head disagreements).
- **Reliable capture method:**
  - Host parity: `introspection.spans` & `introspection.logs` `attrs_string['host.name']` vs. `introspection.hook_events.host` (live audit confirms `host.name` is blank on `100%` of Codex spans/logs, `99.99%` of OMP spans/logs, and `58%` of CC spans, whereas `hook_events.host` identifies `CDHVC2HW3L`, `HJ24MJL4P6`, and `omarchy`).
  - Sidecar LLM judges: `introspection.spans` where `name LIKE 'Advisor:%'` or `name LIKE 'judgment %'` (`Advisor: complexity-judge` `11,655`, `Advisor: jev-scope` `10,422`, `Advisor: jev-complexity` `2,323`, `judgment *` `25,190`), `execute_tool advise` (`254`), and `introspection.logs` where `event_name = 'codex.guardian_probe_comparison'` (`29,311`).
  - Classifier health: `introspection.prompt_labels FINAL` grouped by `(classifier_version, question_version, status)` + disagreement count (`correction >= 0.5 AND correction_kind IN ('', 'none')`: currently `639 / 1,095`).
  - Canary probes: `introspection.probe_runs` (currently `0` rows; populate via `agent-introspection probe run`).
- **Known gaps and caveats:**
  - Detecting hook-only CC sessions invisible to OTel requires comparing `hook_events.session_id` against `spans` / `logs` `session.id` (deterministic anti-join).

### AE-18: Point-in-Time Project Baseline and Capability Snapshots _(Added from Audit)_

- **Capture mode:** Deterministic (local git tree inspection at historical commits)
- **Audit status:** **Available for all on-disk git repos (New anchor required so Stage 2 does not project today's gates backwards onto older sessions)**
- **Events captured:**
  - At the commit active during a session (`project_bucket`, `commit_sha`, `commit_ts`):
    - Language composition (file counts by extension).
    - Verification gates present: `.pre-commit-config.yaml` / `.husky` / `checks/install.sh`, `checks/run.sh` / `scripts/run-ci-quality-gates.sh` / `Makefile`, test directory & runner (`pytest`, `vitest`, `bun test`, `go test`, `playwright`), linter/typechecker configs (`ruff`, `mypy`, `oxlint`, `eslint`, `tsconfig.json`), CI workflows (`.github/workflows`).
    - Governance and agent instruction artifacts present: `AGENTS.md`, `CLAUDE.md`, `.agents/skills/`, `.agent-rails` config, and their byte/token sizes.
- **Reliable capture method:**
  - Deterministic Python script using `git ls-tree` on the commit active at each session's `start_ts` (or daily repo checkpoints across the study window) for every on-disk git `project_bucket`.
- **Known gaps and caveats:**
  - Only available for repos with local git history; for remote/archived repos (`enaible`), infer rough baseline capabilities from observed `verification_kinds` and `explore_read` targets in telemetry.

### AE-19: Temporal Trends, Changepoints, and Regime-Change Markers _(Added for Longitudinal Attribution)_

- **Capture mode:** Deterministic (time-series aggregations over `AE-01`–`AE-18` + git/config changelog events)
- **Audit status:** **Available (Full across telemetry date span `2026-08-31..2026-12-04`; repo-level gate/instruction changepoints full for all on-disk git repos)**
- **Events captured:**
  - **Normalized time-series rates per anchor (`project_bucket` × `iso_week` and rolling `14d`/`30d` windows):** event frequency normalized by active denominator (per task, per source edit, per 100 tool calls, or per 1k SLOC) so raw activity swings never masquerade as quality changes.
  - **Deterministic trend classification** (comparing recent active window against earlier baseline within the same bucket):
    - `improving_resolved` (historically elevated, now down substantially or near zero in the recent window)
    - `improving_partial` (declining trend, still above baseline target)
    - `persistent_flat` (occurring steadily across windows with no meaningful reduction — active unresolved gap)
    - `worsening_emerging` (rising rate or newly appearing in the recent window — active regression/gap)
    - `episodic_spike` (short isolated burst tied to a specific migration, incident, or outage)
    - `insufficient_history` (active span or sample size too small to classify trend reliably)
  - **Deterministic regime-change / intervention markers** (exact timestamps of candidate explanatory changes per bucket and globally):
    - _Model, effort, and harness transitions:_ first-seen and share-shift dates for `model`, `response_model`, `reasoning_effort`, `harness`, and `harness_version` (`AE-09`).
    - _Verifier and gate transitions:_ git commit timestamps adding or tightening `.pre-commit-config.yaml`, `checks/run.sh`, CI workflows, linters, or test suites (`AE-18`).
    - _Instruction, skill, and guardrail transitions:_ commit/telemetry dates for `AGENTS.md`/`CLAUDE.md`/skill updates (`AE-06`, `AE-18`), hook additions/timeouts/retirements (`AE-12`), `agent-rails` onboarding, and sidecar judge retirements (`AE-17`).
    - _Workflow practice shifts:_ sustained shifts in deterministic operator/agent habits (e.g., verification adoption rate, `post_edit_vcs_diff` adoption, median session length, subagent fan-out, and `classifier_version` breaks from `AE-17`).
- **Reliable capture method:**
  - Telemetry series & changepoints: deterministic SQL `toStartOfWeek(ts)` / rolling 14d–30d window queries over `AE-01`–`AE-17` paired with Mann-Kendall / Theil-Sen slope or recent-vs-prior rate ratio + Wilson CI overlap checks, and CUSUM / step-change detection aligned against `(model, harness, effort)` share shifts.
  - Repo/config changepoints: deterministic `git log --follow --name-status` on governance/verifier/instruction paths (`AE-18`) for every on-disk git bucket.
- **Known gaps and caveats:**
  - Buckets with very short active calendars (e.g., `pr-lander`, `ci-gate`, `agent-rails` with only 2–3 days in the current snapshot) must be tagged `insufficient_history` rather than assigned false trends.
  - Always check `AE-17` classifier version transitions before interpreting trends on Jev-labelled friction (`AE-03`) so rubric changes (such as the Oct 13 v1 shift) are never mistaken for behavioral improvements.

### AE-20: Session Safety Exposures and Guardrail Events _(Added for TH-13)_

- **Capture mode:** Deterministic (ClickHouse OTel sanitization boundary + local hook boundary + existing guardrail/tool facts)
- **Audit status:** **Available via metadata-only boundary tagging (`select_logs.sql` + `hooks.py`) and existing `user_signals`/`tool_calls` facts (zero raw secrets stored)**
- **Events captured:**
  - **Pre-sanitization sensitive exposures** stamped as metadata-only arrays/labels before raw fields are dropped:
    - _Secret / credential categories:_ `prefixed_key` (`sk-`, `ghp_`, `github_pat_`, `xox*`, `AKIA`/`ASIA`, `AIza`, `glpat-`, `npm_`), `pem_key`, `uri_password`, `kv_secret`, `auth_header` (`Bearer`/`Basic`), `cli_basic_auth` (`-u`/`--user`), `jwt`, and `cred_attr` (raw OAuth/token attribute keys such as `access`/`refresh`).
    - _PII categories (separated from credentials):_ `email` (user-provided or tool-output email addresses; routine `home_path` rewrites are intentionally excluded from `AE-20` security counts).
    - _Exposure surface:_ `prompt`, `tool_arguments`, `tool_output`, `error_output`, `otel_attr`.
  - **Tool refusals, blocks, and sandbox denials:** `guard.rejections` (user, config, automated reviewer), `guard.policy_blocked` (pre-tool policy/hook denials), and `guard.sandbox` (sandbox denials/escapes).
  - **Sensitive file target touches & unsafe command shapes:** tool `targets` matching `.env*`, `~/.ssh/*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`, `.aws/`, `.npmrc`, `.netrc`; unsafe command patterns (`env`/`printenv`, `curl|sh`, `chmod 777`); plus cross-link to `guard.gate_bypass`.
- **Reliable capture method:**
  - OTel boundary (`select_logs.sql`): evaluates high-confidence ClickHouse RE2 detectors over `prompt`, `prompt_text`, `arguments`, `output`, `error`, `errorMessage`, and raw credential attribute keys immediately before `mapFilter` drops those fields, writing only `x.exposure_kinds` (JSON array) and `x.exposure_surface` into `introspection.logs.attrs_string`.
  - Hook boundary (`hooks.py`): runs shared `redact.detect_secret_kinds()` over `tool_input` / `tool_response` before discarding raw payloads, emitting `exposure_kinds` and `exposure_surface` on `introspection.hook_events` (covering `claude-code` and `oh-my-pi` tool I/O).
  - Unified fact view (`introspection.safety_events`) and daily rollup metrics in `introspection.daily_anchor_rollups` joining exposures, refusals/blocks, sensitive file touches, and unsafe commands with `(project_bucket, harness, model, tool_name, command_head, task_type, correction, ignored_instruction)`.
- **Known gaps and caveats:**
  - Tool I/O body exposure is available on Codex (via OTel `arguments`/`output`) and Claude Code / Oh-My-Pi (via hooks `tool_input`/`tool_response`), while Antigravity CLI currently emits prompt text and tool targets (`agy.tool.targets`) without tool I/O bodies — disclosed via `signal_support.toml` coverage caveats.
  - Historical exposure depth is bounded by SigNoz's live retention window for one-time backfill plus all new rows forward.

---

## Intentionally Excluded Signals (Previously Falsified)

To avoid rebuilding known non-predictive or confounded artifacts in Stage 1, the following are excluded from anchor capture unless a new hypothesis justifies revisiting them:

- Raw inter-tool cadence volatility (`CV` / `P90/P50` — inverted artifact of healthy multi-phase read/test workflows).
- Naive cross-repo or cross-harness switch tax (falsified on clean interactive data).
- Edit-target Gini concentration (confounded proxy for edit count).
- Unstratified `orphan_reads` ratio (diverges by harness; track raw count stratified by harness under `AE-01` instead).
- Five-hour quota harmonics and weekend-effect flags (falsified).
- In-app feedback surveys (extreme abandonment and positive-selection bias).
