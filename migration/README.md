# TypeScript Migration Parity & Verification Harness

This directory holds the frozen golden-corpus parity suite and black-box CLI differential runner used to verify the pure TypeScript / zero-dependency **Node.js ≥18** ESM stack (`packages/`, `telemetry/`, `dashboard/`, and `dist/agent-introspection.mjs`) with zero regressions or capability loss.

## Components

- **Golden Fixture Corpus (`tests/fixtures/migration/*.json`)** locking deterministic parity across core algorithms:
  - `redact_egress.json` — secret/PII redaction, exposure kinds, snippets, error text, egress payload sanitization.
  - `stats_trends.json` — Wilson CI, rate comparison, mix-adjusted rate, weighted ratio CI, Mann-Kendall, Theil-Sen, `classify_trend` (all 6 states, calendar & active_days, continuous shares), CUSUM, EWMA, PCA Q + MEWMA, stop-hook side channel.
  - `command_shape_buckets.json` — command shapes, substantive verification, `normalize_path`, all 9 `BUCKET_CLASSES` & 3 `ACTIVITY_CATEGORIES`, filter expansion.
  - `config_toml.json` — valid/invalid config parsing and local ClickHouse host guard.
  - `error_clustering.json` — signature normalization and MinHash LSH + TF-IDF cosine greedy medoid clustering.
  - `ast_and_git.json` — language detection (18 extensions / 7 languages), test detection, structural snapshots & deltas, 4 comment subtypes, commit kinds, forgotten co-change siblings, forward fault linkage.
  - `trace_import.json` — deterministic synthetic trace parsing across `claude-code`, `codex`, `oh-my-pi`, and `antigravity-cli`.
- **Cross-Module Parity Tests (`migration/ts-parity.test.ts`):** Runs the frozen golden fixtures directly against the TypeScript modules (`packages/*`, `telemetry/protocol/*`, `dashboard/server/*`).
- **Known Drifts Registry (`migration/known-drifts.json`):** Explicitly tracks verified historical drifts so regressions never hide behind undocumented exceptions.
- **Black-Box CLI Differential Runner (`migration/oracle-diff.ts`):** Runs oracle and candidate CLIs in twin strictly-isolated sandbox worlds (`migration/sandbox.ts`, allowlisted env, synthetic `$HOME` & git repo) and compares exit codes, normalized JSON stdout, stderr hygiene, and fake `$HOME` filesystem diffs (`migration/compare.ts`, `migration/cli-matrix.ts`).

## Commands

```bash
# Build the zero-dependency Node.js ≥18 single-file CLI bundle
bun packages/cli/build.ts

# Run golden-corpus parity tests + CLI self-parity
bun test migration/

# Run black-box differential comparison between two CLI builds
bun migration/oracle-diff.ts \
  --oracle "node dist/agent-introspection.mjs" \
  --candidate "node dist/agent-introspection.mjs" \
  --drifts migration/known-drifts.json
```

## Migration Phases (Complete)

1. **Phase 1 (`packages/core`)** — Unified `redact`, `egress`, `command-shape`, `toml`/`config`, `stats`/`trends`, `clickhouse`, `sqlite` (opportunistic `bun:sqlite`/`node:sqlite` → `sqlite3` CLI fallback for Node ≥18), and `service-unit`.
2. **Phase 2 (`packages/facts` + `cli facts/probe`)** — Schema install, rollups, sync, backfill, backup/restore, project buckets, error clustering, Jev classification, probes, and trace import.
3. **Phase 3 (`packages/host` + onboarding CLIs)** — `signoz`, `harness`, `producers`, `relay`/`gateway`, in-process `dashboard` CLI, `schedule`, `setup`, and `doctor`.
4. **Phase 4 (`packages/diagnosis` + `cli diagnose`)** — `scope`, `summary`, `drift`, `session`, `fault_linkage`, 13 themes, `git_extract`/`git_cochange`, `bridges`, `jev_actions`, and `ast_metrics`.
5. **Phase 5 (`checks/` + skills + pure TS/Node cutover)** — Ported check gates and skill helpers (`qa_db.ts`, `ux_explore.ts`) to TypeScript, switched Compose (`deploy/compose.yaml`) and CI (`.github/workflows/ci-quality-gates.yml`) to pure Bun + Node.js ≥18, and removed Python/`uv`.
6. **Post-Parity Improvements** — Resolve tracked drifts (e.g., `known-drifts.json`, `proactive_gap` threshold alignment, `TH-11` metric naming, `omp` prompt exposure tagging, dashboard UI/CSS consolidation) on top of the locked parity baseline.
