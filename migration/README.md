# Golden Corpus & CLI Determinism Harness

This directory holds the frozen golden-corpus regression suite and black-box CLI sandbox runner used to verify the pure TypeScript / zero-dependency **Node.js ≥18** ESM stack (`packages/`, `telemetry/`, `dashboard/`, and `dist/agent-introspection.mjs`).

## Components

- **Golden Fixture Corpus (`tests/fixtures/migration/*.json`)** locking deterministic behavior across core algorithms:
  - `redact_egress.json` — secret/PII redaction, exposure kinds, snippets, error text, egress payload sanitization.
  - `stats_trends.json` — Wilson CI, rate comparison, mix-adjusted rate, weighted ratio CI, Mann-Kendall, Theil-Sen, `classify_trend` (all 6 states, calendar & active_days, continuous shares), CUSUM, EWMA, PCA Q + MEWMA, stop-hook side channel.
  - `command_shape_buckets.json` — command shapes, substantive verification, `normalize_path`, all 9 `BUCKET_CLASSES` & 3 `ACTIVITY_CATEGORIES`, filter expansion.
  - `config_toml.json` — valid/invalid config parsing and local ClickHouse host guard.
  - `error_clustering.json` — signature normalization and MinHash LSH + TF-IDF cosine greedy medoid clustering.
  - `ast_and_git.json` — language detection (18 extensions / 7 languages), test detection, structural snapshots & deltas, and forgotten co-change siblings.
  - `trace_import.json` — deterministic synthetic trace parsing across `claude-code`, `codex`, `oh-my-pi`, and `antigravity-cli`.
- **Cross-Module Golden Tests (`migration/ts-parity.test.ts`):** Runs the frozen golden fixtures directly against `telemetry/protocol/*` and `dashboard/server/*`.
- **Black-Box CLI Sandbox Runner (`migration/oracle-diff.ts`, `migration/sandbox.ts`, `migration/cli-matrix.ts`, `migration/compare.ts`):** Runs the Node.js ≥18 CLI bundle in twin strictly-isolated sandbox worlds (allowlisted env, synthetic `$HOME` & git repo) and verifies deterministic exit codes, normalized JSON stdout, stderr hygiene, and fake `$HOME` filesystem diffs (executed in `packages/cli/cli-app-bundle.test.ts`).

## Commands

```bash
# Build the zero-dependency Node.js ≥18 single-file CLI bundle
bun packages/cli/build.ts

# Run golden-corpus regression tests and comparator unit tests
bun test migration/
```
