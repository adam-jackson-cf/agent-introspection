# introspection-import-traces

## Overview

Guides a new or existing local Agent Introspection user through discovering existing harness trace files (`claude-code`, `codex`, `oh-my-pi`, `antigravity-cli`), agreeing on target directories and date window, previewing sanitized counts via dry-run, importing idempotently into ClickHouse, refreshing snapshots and rollups, and verifying dataset health.

## When to use it

- Bootstrapping a fresh local Agent Introspection / SigNoz ClickHouse store with historical harness traces so analysis works immediately.
- Backfilling specific local trace directories or date windows from supported harnesses without duplicating sessions already captured live.
- Importing exported trace directories copied from another workstation with an explicit `--host` attribution tag.

## Example prompts

- Import my existing local trace files across all supported harnesses to bootstrap my Agent Introspection dataset.
- Discover what Claude Code, Codex, and Antigravity traces I have from the last 14 days and preview an import before writing to ClickHouse.
- Backfill my local oh-my-pi sessions from ~/backups/omp-sessions into ClickHouse using host tag work-laptop.

## References

- [references/harness-locations.md](references/harness-locations.md): Default trace roots, override flags, deduplication, and sanitization rules.
- [references/step-0-preflight-workflow.md](references/step-0-preflight-workflow.md): CLI, topology, and ClickHouse facts-store preflight.
- [references/step-1-discover-sources-workflow.md](references/step-1-discover-sources-workflow.md): Read-only discovery and user scope agreement.
- [references/step-2-preview-dry-run-workflow.md](references/step-2-preview-dry-run-workflow.md): Dry-run parsing preview and write confirmation.
- [references/step-3-execute-import-workflow.md](references/step-3-execute-import-workflow.md): Idempotent ClickHouse import and rollup refresh.
- [references/step-4-verify-dataset-workflow.md](references/step-4-verify-dataset-workflow.md): Post-import status, invariants, and diagnostic readiness check.
