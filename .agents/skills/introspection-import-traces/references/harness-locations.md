# Supported Harness Locations and Safety Guarantees

## Objective

Define default local trace roots, environment overrides, deduplication rules, and sanitization invariants for `facts import`.

## Guidance

- `claude-code`: default roots `~/.claude/projects` and `$CLAUDE_CONFIG_DIR/projects` (when `CLAUDE_CONFIG_DIR` is set), matching `**/*.jsonl`.
- `codex` (sub-harnesses `codex_cli_rs`, `codex-app-server`, `codex_exec`): default roots `$CODEX_HOME/sessions`, `$CODEX_HOME/archived_sessions`,
  `~/.codex/sessions`, `~/.codex/archived_sessions`, and macOS Orca paths `~/Library/Application Support/orca/codex-accounts/*/home/sessions`,
  matching `**/*.jsonl`.
- `oh-my-pi`: default roots `~/.omp/agent/sessions` and `~/.omp/agent/custom-session-files`, matching `**/*.jsonl` (excludes `changes.jsonl`).
- `antigravity-cli`: default root `~/.gemini/antigravity-cli/brain`, matching `**/transcript.jsonl`; reads `conversation_summaries.db` read-only
  for parent session attribution when present.
- Source override rule: passing `--source <harness>=<source_path>` overrides default roots for that harness only; add `--no-defaults` to disable
  default roots for every harness not named via `--source`.
- Window rule: default lookback is `--days 30` (UTC). Pass `--days 0` for all history, or use `--since <YYYY-MM-DD>` and optional `--until <YYYY-MM-DD>`.
  Never combine a non-default `--days` value with `--since`.
- Idempotency rule: rows write directly into `ReplacingMergeTree` tables (`introspection.spans`, `introspection.logs`, `introspection.hook_events`)
  with deterministic SHA-256 IDs. By default, sessions already present in ClickHouse are skipped; `--include-existing` re-imports them idempotently.
- Sanitization rule: raw prompts, assistant responses, raw tool outputs, credentials, emails, and raw home paths are never stored. Prompt logs always
  carry `x.prompt_redacted = '1'` and `prompt_status = 'REDACTED'`; attribute values and `status_message` are UTF-8 byte-capped for ClickHouse safety.
- Facts-store safety: never drop or truncate `introspection.spans`, `logs`, `hook_events`, `canonical_events`, `prompt_labels`, `probe_runs`,
  or `daily_anchor_rollups`.
