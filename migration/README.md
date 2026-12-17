# Stage 1: TypeScript Migration Verification Harness

This directory holds the **Stage 1 differential oracle harness** and cross-language parity suite used to migrate the Python package (`src/agent_introspection/`) to zero-dependency **Node.js ≥18** ESM TypeScript with zero regressions or capability loss.

## Components

- **Golden Fixture Corpus (`tests/fixtures/migration/*.json`)** generated and verified by `tests/migration/generate_corpus.py` (enforced in T1 by `tests/migration/test_golden_corpus.py`):
  - `redact_egress.json` — secret/PII redaction, exposure kinds, snippets, error text, egress payload sanitization.
  - `stats_trends.json` — Wilson CI, rate comparison, mix-adjusted rate, weighted ratio CI, Mann-Kendall, Theil-Sen, `classify_trend` (all 6 states, calendar & active_days, continuous shares), CUSUM, EWMA, PCA Q + MEWMA, stop-hook side channel.
  - `command_shape_buckets.json` — command shapes, substantive verification, `normalize_path`, all 9 `BUCKET_CLASSES` & 3 `ACTIVITY_CATEGORIES`, filter expansion.
  - `config_toml.json` — valid/invalid config parsing and local ClickHouse host guard.
  - `error_clustering.json` — signature normalization and MinHash LSH + TF-IDF cosine greedy medoid clustering.
  - `ast_and_git.json` — language detection (18 extensions / 7 languages), test detection, structural snapshots & deltas, 4 comment subtypes, commit kinds, forgotten co-change siblings, forward fault linkage.
  - `trace_import.json` — deterministic synthetic trace parsing across `claude-code`, `codex`, `oh-my-pi`, and `antigravity-cli`.
- **Cross-Language Parity Tests (`migration/ts-parity.test.ts`):** Runs the golden fixtures directly against existing TS modules (`telemetry/protocol/*`, `dashboard/server/*`).
- **Known Drifts Registry (`migration/known-drifts.json`):** Explicitly tracks verified pre-existing drifts between current TS and the Python oracle so regressions never hide behind undocumented exceptions.
- **Black-Box CLI Differential Runner (`migration/oracle-diff.ts`):** Runs oracle and candidate CLIs in twin strictly-isolated sandbox worlds (`migration/sandbox.ts`, allowlisted env, synthetic `$HOME` & git repo) and compares exit codes, normalized JSON stdout, stderr hygiene, and fake `$HOME` filesystem diffs (`migration/compare.ts`, `migration/cli-matrix.ts`).

## Commands

```bash
# Regenerate or verify frozen golden fixtures from the Python oracle
uv run python -m tests.migration.generate_corpus --check
uv run python -m tests.migration.generate_corpus --write

# Run cross-language TS parity tests + CLI oracle-diff self-parity
bun test migration/

# Run differential CLI comparison between Python oracle and a TS candidate
bun migration/oracle-diff.ts \
  --oracle ".venv/bin/agent-introspection" \
  --candidate "node dist/agent-introspection.mjs" \
  --drifts migration/known-drifts.json
```

## Migration Order (Baseline Parity First, Improvements After)

1. **Phase 1 (`core`)** — Unify `redact`, `egress`, `command-shape`, `toml`/`config`, `stats`/`trends`, `clickhouse`, `sqlite` (opportunistic `bun:sqlite`/`node:sqlite` → `sqlite3` CLI fallback for Node ≥18), and `service-unit`.
2. **Phase 2 (`facts` + `cli facts/probe`)** — Schema install, rollups, sync, backfill, backup/restore, project buckets, error clustering, Jev classification, probes, and trace import.
3. **Phase 3 (`host` + onboarding CLIs)** — `signoz`, `harness`, `producers`, `relay`/`gateway`, in-process `dashboard` CLI, `schedule`, `setup`, and `doctor`.
4. **Phase 4 (`diagnosis` + `cli diagnose`)** — `scope`, `summary`, `drift`, `session`, `fault_linkage`, 13 themes, `git_extract`/`git_cochange`, `bridges`, `jev_actions`, and `ast_metrics`.
5. **Phase 5 (`checks/` + skills + Python removal)** — Port remaining check scripts and skill helpers to TS and drop Python/`uv` from runtime, Docker, and CI.
6. **Post-Parity Improvements** — Resolve tracked drifts (e.g., `known-drifts.json`, `proactive_gap` threshold alignment, `TH-11` metric naming, `omp` prompt exposure tagging, dashboard UI/CSS consolidation) once baseline parity is locked in.
