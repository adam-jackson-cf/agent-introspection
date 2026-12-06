# Project Buckets (Stage 0 Live Telemetry Inventory)

This inventory records the distinct project buckets extracted deterministically from live ClickHouse telemetry (`2026-08-31` through `2026-12-04`) and profiled against local repositories on disk.

## Deterministic Attribution Method and Coverage Lift

Raw `task_diagnostics_snapshot.repo_key` attributed only **`51.8%` (`6,347 / 12,261`)** of tasks (`5.2%` on `codex_exec`, `34.0%` on `codex-app-server`) and fragmented worktrees/subdirectories into noise keys (`.agents`, `.`, `dashboard`, `raidar-reboot-impl`).

Combining five deterministic path sources and normalizing worktrees, subdirectories, and NUC `pr-lander` paths into canonical `project_bucket` IDs:

1. `introspection.tool_calls_snapshot` (`workdir` + `targets`, mapped to both `session_id` and `root_session_id`)
2. `introspection.spans` Codex bridge (`trace_id` joining `attrs_string['thread.id']` to `attrs_string['cwd']`, recovering `3,315` unique Codex sessions)
3. `introspection.logs` (`attrs_string['x.workdir']` and `attrs_string['cwd']`)
4. `introspection.hook_events` (`attrs_string['workdir']`)
5. Shared `spans.trace_id` propagation linking subagent `conversation.id`s to their root session bucket

### Coverage Before vs. After (`task_diagnostics_snapshot`, `N = 12,261`)

| Harness            |      Before (`repo_key != ''`) |        After (`project_bucket`) |           Lift |
| ------------------ | -----------------------------: | ------------------------------: | -------------: |
| `oh-my-pi`         |      `3,288 / 5,281` (`62.3%`) |       `3,607 / 5,281` (`68.3%`) |      `+6.0 pp` |
| `claude-code`      |      `2,424 / 3,475` (`69.8%`) |       `3,015 / 3,475` (`86.8%`) |     `+17.0 pp` |
| `codex_exec`       |         `101 / 1,927` (`5.2%`) |       `1,913 / 1,927` (`99.3%`) |     `+94.1 pp` |
| `codex-app-server` |        `484 / 1,423` (`34.0%`) |       `1,419 / 1,423` (`99.7%`) |     `+65.7 pp` |
| `codex_cli_rs`     |           `50 / 155` (`32.3%`) |          `155 / 155` (`100.0%`) |     `+67.7 pp` |
| **Total**          | **`6,347 / 12,261` (`51.8%`)** | **`10,109 / 12,261` (`82.4%`)** | **`+30.6 pp`** |

- **`100.0%`** of all source-code editing tasks (`935 / 935`) and **`100.0%`** of all verification calls (`12,284 / 12,284`) in `task_diagnostics_snapshot` are attributed to a canonical bucket.
- All `2,152` remaining `unattributed` tasks (`1,674` `oh-my-pi`, `460` `claude-code`, `14` `codex_exec`, `4` `codex-app-server`) have **`0` source edits** and **`0` verification calls** (zero-tool Q&A/chat or pre-hook Sept sessions).

---

## Discovered Project Buckets by Class

### 1. Active Code Repositories (On Disk with Git — Eligible for Full `AE-01`–`AE-18` Including AST/Git)

| Project Bucket        |   Tasks | Tool Calls | Edits (TC) | Verify Calls |  Task USD | Date Range     | Harnesses                 | Languages (Local)                    | Current Baseline Gates (Local)                                                       |
| --------------------- | ------: | ---------: | ---------: | -----------: | --------: | -------------- | ------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------ |
| `factory-x-loops`     | `1,373` |   `48,638` |    `2,866` |      `3,393` | `$11,219` | `09-14..10-28` | CC, PI, CdxEx, CdxCLI     | Python, TS/JS (`650` tests)          | `tests`, `AGENTS/CLAUDE.md` _(no pre-commit/CI locally)_                             |
| `agent-introspection` |   `406` |   `15,491` |    `1,571` |        `806` |  `$3,426` | `09-29..12-04` | CC, CdxEx, PI, CdxApp     | Python, TS/React, SQL (`74` tests)   | `pre-commit`, `tests`, `CI`, `checks/run.sh`, `AGENTS.md`, `skills`                  |
| `raidar`              |   `392` |   `44,652` |    `4,741` |        `646` |  `$9,829` | `09-29..12-03` | PI, CC, CdxCLI, CdxEx     | Python, TS/JS, Shell (`2,792` tests) | `pre-commit`, `tests`, `CI`, `gate-script`, `Makefile`, `AGENTS/CLAUDE.md`, `skills` |
| `financial-planner`   |   `291` |   `11,090` |      `397` |        `581` |  `$2,685` | `09-30..11-05` | CC, CdxApp, CdxEx, CdxCLI | Python (`136` tests)                 | `tests`, `CI`, `AGENTS/CLAUDE.md`, `skills` _(no pre-commit locally)_                |
| `enaible-analyzers`   |   `181` |   `10,130` |      `582` |        `349` |  `$2,240` | `11-16..12-04` | CC, CdxEx, PI             | Python, Shell, Go (`1,380` tests)    | `pre-commit`, `tests`, `CI`, `gate-script`, `AGENTS.md`, `skills`                    |
| `scout`               |   `101` |   `50,641` |    `5,396` |        `994` |  `$6,944` | `10-16..12-03` | PI, CdxEx                 | Go, Python, TS (`3,979` tests)       | `tests`, `CI`, `AGENTS/CLAUDE.md`, `skills` _(no pre-commit locally)_                |
| `agent-rails`         |    `52` |    `2,800` |       `78` |        `166` |     `$39` | `12-02..12-04` | CdxEx                     | Python, TS (`167` tests)             | `tests`, `gate-script`, `AGENTS.md`, `skills`                                        |
| `game-system`         |    `37` |   `21,545` |    `3,950` |        `127` |  `$1,284` | `10-28..12-02` | PI, CC, CdxEx             | TypeScript (`330` tests)             | `tests`, `CI`, `AGENTS/CLAUDE.md`, `skills`                                          |
| `pr-lander`           |    `25` |    `1,379` |       `63` |        `169` |     `$14` | `12-02..12-03` | CdxEx                     | Python, Shell (`12` tests)           | `tests`, `AGENTS.md`, `skills`                                                       |
| `slop-code-bench`     |    `24` |    `3,303` |      `347` |         `76` |    `$372` | `09-13..12-03` | PI, CdxEx                 | Python (`220` tests)                 | `tests`, `CI`, `AGENTS/CLAUDE.md`, `skills`                                          |
| `ci-gate`             |    `14` |      `724` |       `56` |         `74` |      `$7` | `12-02..12-03` | CdxEx                     | Python, Shell (`6` tests)            | `tests`                                                                              |
| `inertia-bench`       |     `4` |      `110` |        `6` |          `1` |     `$15` | `10-22..11-04` | PI                        | Markdown/bench                       | `AGENTS.md`                                                                          |
| `security`            |     `1` |          — |          — |          `0` |      `$0` | —              | CdxApp                    | Python, TS/JS                        | `AGENTS.md`                                                                          |

_(Note: `scout` and `game-system` have large tool-call and edit volumes relative to root task counts because `oh-my-pi` runs long multi-step / subagent-heavy root turns.)_

### 2. Code Repositories Not on Local Disk (Telemetry-Only Unless Cloned)

| Project Bucket        |   Tasks | Tool Calls | Edits (TC) | Verify Calls | Task USD | Date Range     | Harnesses                           | Notes                                                                   |
| --------------------- | ------: | ---------: | ---------: | -----------: | -------: | -------------- | ----------------------------------- | ----------------------------------------------------------------------- |
| `enaible`             | `1,217` |   `10,379` |      `149` |        `340` | `$2,406` | `09-13..10-28` | CdxEx (`1,107`), CC, CdxCLI, CdxApp | Heavily dominated by headless `codex_exec` batch runs (`91%` of tasks). |
| `agent-observability` |    `69` |      `601` |       `65` |          `0` |   `$426` | `09-28..10-11` | CC, PI, CdxEx                       | Early precursor to `agent-introspection`; no local checkout.            |

### 3. Agent Config, Extensions, and Skills Repositories (On Disk with Git)

| Project Bucket    |   Tasks | Tool Calls | Edits (TC) | Verify Calls |  Task USD | Date Range     | Harnesses              | Languages & Local Gates                                                                      |
| ----------------- | ------: | ---------: | ---------: | -----------: | --------: | -------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `oh-my-pi-config` | `2,907` |   `98,082` |    `5,812` |      `2,618` | `$14,694` | `09-28..12-03` | PI, CC, CdxEx, CdxCLI  | Python, TS/JS, Markdown (`591` tests, `gate-script`, `skills`).                              |
| `skills`          |   `266` |    `9,635` |    `1,364` |        `384` |  `$2,714` | `11-15..12-04` | PI, CC, CdxEx          | Markdown, Python, Shell (`10` tests, `pre-commit`, `CI`, `gate-script`, `AGENTS/CLAUDE.md`). |
| `omp-scratchpad`  |    `91` |      `113` |       `19` |         `36` |     `$10` | `11-28..11-29` | PI                     | TS/JS (`tests`); short-lived scratchpad.                                                     |
| `dot-agents`      |    `83` |    `6,268` |      `664` |        `156` |    `$883` | `10-06..12-01` | CC, PI, CdxApp, CdxCLI | Markdown, Python (`81` tests, `CI`, `AGENTS.md`, `skills`).                                  |

### 4. Docs, Research, and Planning Buckets _(Non-Software-Product Tier)_

| Project Bucket               | Tasks | Tool Calls | Edits (TC) | Verify Calls | Task USD | Date Range     | Harnesses             | Notes                                                                 |
| ---------------------------- | ----: | ---------: | ---------: | -----------: | -------: | -------------- | --------------------- | --------------------------------------------------------------------- |
| `code-research`              | `607` |   `11,101` |      `315` |        `312` |   `$374` | `09-13..12-04` | CdxApp (`606`), CdxEx | Research/experiments repo (not on disk).                              |
| `project-planning`           | `376` |    `3,926` |      `273` |          `1` |   `$735` | `09-18..11-04` | CdxApp, CC            | Planning docs (`Verify = 1` across `376` tasks — expected for prose). |
| `tech-recruitment-framework` | `179` |    `2,428` |      `206` |         `14` |   `$828` | `10-08..11-30` | CC, PI                | Markdown repo on disk (`CI`, `AGENTS/CLAUDE.md`).                     |
| `resume`                     | `169` |      `317` |       `18` |         `95` |    `$10` | `11-04..11-13` | PI                    | Personal Markdown repo on disk.                                       |
| `docs:planning`              |  `59` |    `2,081` |      `264` |          `0` |    `$69` | `11-18..11-26` | CdxApp                | Standalone `~/Planning` docs.                                         |

### 5. Non-Product / Synthetic / Automated Buckets _(Isolate From Primary Engineering Studies)_

| Bucket Class    | Buckets                                                                                                                                                             |   Tasks | Tool Calls | Task USD | Why Isolate                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------: | ---------: | -------: | ---------------------------------------------------------------------------------------------------------------- |
| `eval_sandbox`  | `eval:test-guidance` (`232`), `eval:scout-benchmarks` (`54`), `eval:agent-rails-sandboxes` (`27`), `eval:setup-repo-proofs` (`25`), `eval:enaible-sandboxes` (`18`) |   `356` |  `10,227+` |   `$995` | Synthetic skill/proof benchmark runs in `/tmp`; not representative of organic repo engineering.                  |
| `automated_bot` | `bot:research-radar` (`134`), `bot:pipeline-monitor` (`126`), `bot:paperclip-agents` (`12`)                                                                         |   `272` |    `9,307` |   `$162` | Headless scheduled bots; study separately under `TH-09` (billing) / `TH-05` (caching).                           |
| `scratch_tmp`   | `scratch:tmp` (`453`), `scratch:claude-scratchpad` (`4`)                                                                                                            |   `457` |   `1,244+` |    `$48` | Ephemeral `/tmp` smoke tests and scratchpads.                                                                    |
| `personal_chat` | `personal:mac-maintenance` (`48`), `personal:codex-chats` (`11`)                                                                                                    |    `59` |    `1,444` |    `$27` | Non-code desktop maintenance & ad-hoc chats.                                                                     |
| `system_memory` | `system:codex-memories` (`41`)                                                                                                                                      |    `41` |      `429` |     `$1` | Automated Codex memory consolidation jobs.                                                                       |
| `unattributed`  | `unattributed` (`2,152`)                                                                                                                                            | `2,152` |   `46,716` | `$4,593` | `0` source edits & `0` verifications in `task_diagnostics_snapshot`; mostly 0-tool chat or pre-hook Sept traces. |

---

## Recommended Study Scope Candidates (For Parameter Selection)

To compare like with like while keeping AST/git quality (`AE-15`, `AE-16`, `AE-18`) fully computable:

- **Tier A — Long-Lived Multi-Gate Code Repos (Full `AE-01`–`AE-18`):** `agent-introspection`, `raidar`, `enaible-analyzers`, `scout`, `game-system`, `financial-planner`, `factory-x-loops`, `slop-code-bench` (plus newer `agent-rails` / `pr-lander` / `ci-gate` once volume grows).
- **Tier B — Agent Config & Skills Repos (Separate Class — High Markdown/Rule Share):** `oh-my-pi-config`, `skills`, `dot-agents`.
- **Tier C — Non-Code / Planning / Docs (Separate Class — Never Score on Software Test Gates):** `code-research`, `project-planning`, `tech-recruitment-framework`, `resume`.
- **Explicitly Excluded From Interactive Engineering Themes:** `eval:*`, `bot:*`, `scratch:*`, `personal:*`, `system:*`, `unattributed`, and headless `codex_exec` batch runs (e.g., `enaible` batch) unless explicitly studied under `TH-09` / `TH-05` / `TH-12`.
