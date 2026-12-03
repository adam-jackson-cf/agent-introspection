---
name: code-structure
description: Locate code owners and follow Agent Introspection import boundaries and static gate conventions.
---

# Code structure

| Area                                                                                                         | Ownership                                                                                                                |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `src/agent_introspection/cli.py`, `cli_*.py`                                                                 | Command routing, argument handling, and terminal output                                                                  |
| `config.py`, `command_shape.py`, `json_types.py`, `interventions.py`, `workflow.py`                          | Independent configuration, command normalization, shared types, intervention vocabulary, and SQLite workflow persistence |
| `facts.py`, `facts_sql/`, `capabilities.py`, `profiles.py`                                                   | ClickHouse SQL, signal registry, harness coverage, and profile data                                                      |
| `hooks.py`, `hook_runtime/`, `spool.py`, `inbox.py`                                                          | Event capture, delivery, and ingestion                                                                                   |
| `setup_flow.py`, `doctor*.py`, `harness_config.py`, `hook_install.py`, `schedule.py`, `dashboard_service.py` | Installation, diagnostics, and host integration                                                                          |
| `findings.py`, `evidence.py`, `candidates.py`, `drafting.py`, `review.py`, `proposals.py`, `evaluation.py`   | Findings and the intervention workflow                                                                                   |
| `dashboard/server.ts`, `dashboard/server/`                                                                   | Bun HTTP routes, ClickHouse queries, and workflow access                                                                 |
| `dashboard/src/`                                                                                             | React views, rendering, and UI state                                                                                     |
| `gates/`, `scripts/run-ci-quality-gates.sh`                                                                  | Repository verification and gate entry points                                                                            |

## Import boundaries

- CLI entry points and adapters can call application modules. Application modules stay independent of the CLI. `setup_flow` has one existing dependency on `cli_doctor` for its host probe adapter.
- Foundation modules in the second row of the table stay independent of the other package modules.
- Keep host, network, and subprocess access behind owned adapters. Follow the [Python conventions](../python-conventions/SKILL.md) for module and object choices.
- Keep dashboard queries in `dashboard/server/` and keep React rendering in `dashboard/src/`. TypeScript import rules are in `oxlint.config.ts`.

## Static checks

- Run `bash scripts/run-ci-quality-gates.sh static` for lock parity, Ruff, mypy, Python import boundaries, Oxlint, Markdownlint, Prettier, TypeScript, ShellCheck, shfmt, and the dashboard format and build checks.
- Run `bash scripts/run-ci-quality-gates.sh check architecture` for the Python import contract alone. It checks static absolute and relative imports, including imports inside functions.
- Run `bash scripts/run-ci-quality-gates.sh check <name> [path ...]` for a named check, or `bash scripts/fix-quality-gates.sh` for supported automatic fixes. Stage new files before running checks that discover files through Git.
