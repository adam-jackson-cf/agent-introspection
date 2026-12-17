"""Golden fixture builders for error clustering, AST/git metrics, and trace import."""

from __future__ import annotations

import json
import tempfile
from dataclasses import asdict
from pathlib import Path
from typing import Any

from agent_introspection.diagnosis import ast_metrics, fault_linkage, git_cochange, git_extract
from agent_introspection.facts import (
    error_clustering,
    trace_import_agy,
    trace_import_claude,
    trace_import_codex,
    trace_import_omp,
    trace_import_rows as ti_rows,
)


def build_error_clustering_corpus() -> dict[str, Any]:
    raw_signatures = [
        "AssertionError at /tmp/work-123/test.py:42 expected 200 got 500",
        "AssertionError at /tmp/work-999/test.py:88 expected 200 got 500",
        (
            "Connection refused 10.0.0.5:8123 at 2026-06-10T10:00:00Z "
            "req 550e8400-e29b-41d4-a716-446655440000"
        ),
        (
            "Connection refused 10.0.0.9:8123 at 2026-06-10T11:15:00Z "
            "req 660e8400-e29b-41d4-a716-446655440001"
        ),
        "ModuleNotFoundError: No module named 'foo_bar_baz'",
    ]
    normalized = [
        {"raw": sig, "normalized": error_clustering.normalize_signature(sig)}
        for sig in raw_signatures
    ]
    records = [
        error_clustering.ErrorRecord(
            signature=sig,
            count=count,
            command_head=head,
            error_category=cat,
            harness="claude-code",
            project_bucket="repo:demo",
        )
        for sig, count, head, cat in (
            (raw_signatures[0], 5, "pytest", "test_or_lint"),
            (raw_signatures[1], 4, "pytest", "test_or_lint"),
            (raw_signatures[2], 3, "curl", "env_missing"),
            (raw_signatures[3], 2, "curl", "env_missing"),
            (raw_signatures[4], 1, "python", "env_missing"),
        )
    ]
    summary = error_clustering.summarize_error_clusters(records)
    return {
        "schema_version": 1,
        "normalize_signature": normalized,
        "records": [asdict(rec) for rec in records],
        "summary": summary,
    }


_AST_SAMPLES: tuple[tuple[str, str], ...] = (
    (
        "src/app.py",
        "\n".join([
            "from typing import Any, cast",
            '__all__ = ["compute"]',
            "def compute(items: list[Any], flag: bool = False) -> int:",
            "    total = 0",
            "    if flag:",
            "        for x in items:",
            "            total += cast(int, x)  # type: ignore[arg-type]",
            "    try:",
            "        return total",
            "    except ValueError:",
            "        pass",
            "    return 0",
        ]),
    ),
    (
        "tests/test_app.py",
        "\n".join([
            "import time",
            "from unittest.mock import MagicMock",
            "def test_compute() -> None:",
            "    m = MagicMock()",
            "    time.sleep(0.01)",
            "    assert m is not None",
        ]),
    ),
    (
        "web/calc.ts",
        "\n".join([
            'import { helper } from "./helper";',
            "export function calc(x: any, flag: boolean): number {",
            "  try {",
            "    return flag ? helper(x) : 0;",
            "  } catch {}",
            "  return -1;",
            "}",
        ]),
    ),
    (
        "cmd/worker.go",
        "\n".join([
            "package main",
            'import "fmt"',
            "func Run(n int) int {",
            "  _, _ = fmt.Println(n) // nolint:errcheck",
            "  if n > 0 { return n }",
            "  return 0",
            "}",
        ]),
    ),
    ("scripts/run.sh", "#!/usr/bin/env bash\nbuild_all() {\n  echo ok\n}\n"),
    ("sql/v.sql", "CREATE OR REPLACE VIEW introspection.demo AS SELECT 1;\n"),
    ("docs/notes.md", "# Title\n\n## Details\nBody text.\n"),
    ("assets/data.bin", "plain line\n"),
)


def build_ast_and_git_corpus() -> dict[str, Any]:
    lang_paths = [
        "src/a.py",
        "stubs/a.pyi",
        "web/a.ts",
        "web/a.tsx",
        "web/a.mts",
        "web/a.cts",
        "web/a.js",
        "web/a.jsx",
        "web/a.mjs",
        "web/a.cjs",
        "cmd/a.go",
        "scripts/a.sh",
        "scripts/a.bash",
        "scripts/a.zsh",
        "sql/a.sql",
        "docs/a.md",
        "docs/a.markdown",
        "assets/logo.png",
    ]
    snapshots = [
        {
            "path": path,
            "source": src,
            "snapshot": asdict(ast_metrics.analyze_source(path, src)),
        }
        for path, src in _AST_SAMPLES
    ]
    before_snap = ast_metrics.analyze_source(
        "src/app.py", "def compute(x: int) -> int:\n    return x\n"
    )
    after_snap = ast_metrics.analyze_source("src/app.py", _AST_SAMPLES[0][1])
    deltas = [asdict(d) for d in ast_metrics.diff_file_snapshots(before_snap, after_snap)]

    comment_lines = [
        "# type: ignore[assignment]",
        "# TODO: revisit after migration",
        "# Step 1: helper function to compute totals",
        "# Preserve UTC midnight boundary for ClickHouse partition pruning",
    ]
    commit_subjects = [
        'Revert "feat: add thing"',
        "fixup! add parser",
        "fix(facts): guard empty rollup",
        "feat: add golden corpus",
    ]
    cochange_graph = {"src/a.py": [("tests/test_a.py", 0.85, 6), ("docs/a.md", 0.6, 4)]}
    entity_changes = [
        {
            "project_bucket": "repo:demo",
            "file_path": "src/app.py",
            "qualified_name": "compute",
            "change_type": "modified",
            "commit_sha": "aaa111",
            "commit_ts": "2026-09-01T10:00:00Z",
            "cognitive_delta": 3,
            "model": "claude-opus-4-6",
            "harness": "claude-code",
        }
    ]
    telemetry_events = [
        {
            "project_bucket": "repo:demo",
            "file_path": "src/app.py",
            "ts": "2026-09-01T14:00:00Z",
            "event_kind": "verify_failure",
        },
        {
            "project_bucket": "repo:demo",
            "file_path": "src/app.py",
            "ts": "2026-09-05T10:00:00Z",
            "event_kind": "user_correction",
        },
    ]
    linked = [asdict(rec) for rec in fault_linkage.link_faults(entity_changes, telemetry_events)]
    return {
        "schema_version": 1,
        "detect_language": [
            {
                "path": p,
                "language": ast_metrics.detect_language(p),
                "is_test_file": ast_metrics.is_test_file(p),
            }
            for p in lang_paths
        ],
        "snapshots": snapshots,
        "diff_deltas": deltas,
        "classify_comments": {
            "language": "python",
            "lines": comment_lines,
            "expected": git_extract.classify_comments(comment_lines, "python"),
        },
        "classify_commit_kind": [
            {"subject": s, "kind": git_extract.classify_commit_kind(s)} for s in commit_subjects
        ],
        "forgotten_siblings": {
            "touched": ["src/app.py", "src/a.py"],
            "graph": {k: [list(v) for v in vs] for k, vs in cochange_graph.items()},
            "expected": git_cochange.detect_forgotten_siblings(
                ["src/app.py", "src/a.py"], cochange_graph
            ),
        },
        "fault_linkage": {
            "entity_changes": entity_changes,
            "telemetry_events": telemetry_events,
            "expected": linked,
        },
    }


def _write_jsonl(path: Path, records: list[dict[str, Any]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    return path


def _summarize_parsed(parsed: ti_rows.ParsedSession | None) -> dict[str, Any]:
    if parsed is None:
        return {"parsed": None}
    return {
        "harness": parsed.harness,
        "session_id": parsed.session_id,
        "turns": parsed.turns,
        "model_calls": parsed.model_calls,
        "tool_calls": parsed.tool_calls,
        "malformed_lines": parsed.malformed_lines,
        "spans": parsed.spans,
        "logs": parsed.logs,
        "hook_events": parsed.hook_events,
    }


def build_trace_import_corpus() -> dict[str, Any]:
    secret_parts = ("sk-ant-api03-", "CANARYTRACE0123456789ABCDEF")
    secret = "".join(secret_parts)
    opts = ti_rows.ParseOptions(host_name="fixture-host")

    claude_records = [
        {
            "type": "user",
            "sessionId": "sess-claude-golden",
            "cwd": "/Users/alice/Projects/demo-repo",
            "version": "2.1.100",
            "timestamp": "2026-06-10T10:00:00.000Z",
            "promptId": "p-1",
            "message": {"role": "user", "content": f"Check auth with {secret}"},
        },
        {
            "type": "assistant",
            "sessionId": "sess-claude-golden",
            "timestamp": "2026-06-10T10:00:05.000Z",
            "message": {
                "id": "msg_01",
                "model": "claude-opus-4-6",
                "stop_reason": "tool_use",
                "usage": {"input_tokens": 120, "cache_read_input_tokens": 500, "output_tokens": 60},
                "content": [
                    {
                        "type": "tool_use",
                        "id": "t1",
                        "name": "Bash",
                        "input": {"command": "pytest tests/"},
                    },
                ],
            },
        },
    ]
    codex_records = [
        {
            "timestamp": "2026-06-11T10:00:00.000Z",
            "type": "session_meta",
            "payload": {
                "id": "sess-codex-golden",
                "cwd": "/Users/alice/Projects/demo-repo",
                "originator": "codex_cli_rs",
                "cli_version": "0.100.0",
                "source": "cli",
            },
        },
        {
            "timestamp": "2026-06-11T10:00:01.000Z",
            "type": "event_msg",
            "payload": {"type": "user_message", "message": "Run tests"},
        },
        {
            "timestamp": "2026-06-11T10:00:02.000Z",
            "type": "response_item",
            "payload": {
                "type": "function_call",
                "name": "exec_command",
                "call_id": "call_1",
                "arguments": json.dumps({"cmd": "pytest -q"}),
            },
        },
        {
            "timestamp": "2026-06-11T10:00:03.000Z",
            "type": "response_item",
            "payload": {"type": "function_call_output", "call_id": "call_1", "output": "ok\n"},
        },
    ]
    omp_records: list[dict[str, Any]] = [
        {
            "type": "session",
            "id": "sess-omp-golden",
            "timestamp": "2026-06-12T10:00:00.000Z",
            "cwd": "/Users/alice/Projects/demo-repo",
        },
        {
            "type": "message",
            "id": "m1",
            "timestamp": "2026-06-12T10:00:01.000Z",
            "message": {"role": "user", "content": [{"type": "text", "text": "Fix lint"}]},
        },
        {
            "type": "message",
            "id": "m2",
            "timestamp": "2026-06-12T10:00:04.000Z",
            "message": {
                "role": "assistant",
                "model": "claude-sonnet-4-6",
                "stopReason": "stop",
                "usage": {"input": 100, "output": 40, "cacheRead": 200, "cacheWrite": 0},
                "content": [{"type": "text", "text": "Done"}],
            },
        },
    ]
    agy_records: list[dict[str, Any]] = [
        {
            "stepIndex": 1,
            "type": "USER_INPUT",
            "timestamp": "2026-06-13T10:00:00.000Z",
            "userInput": {"items": [{"text": "Inspect repo"}]},
        },
        {
            "stepIndex": 2,
            "type": "PLANNER_RESPONSE",
            "timestamp": "2026-06-13T10:00:03.000Z",
            "model": "gemini-3-pro",
            "usage": {"inputTokens": 250, "outputTokens": 75, "cachedInputTokens": 100},
        },
    ]

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        claude_path = _write_jsonl(root / "claude.jsonl", claude_records)
        codex_path = _write_jsonl(root / "codex.jsonl", codex_records)
        omp_path = _write_jsonl(root / "omp.jsonl", omp_records)
        agy_path = _write_jsonl(root / "agy" / "sess-agy-golden" / "transcript.jsonl", agy_records)
        results = {
            "claude-code": _summarize_parsed(
                trace_import_claude.parse_claude_file(claude_path, opts)
            ),
            "codex": _summarize_parsed(trace_import_codex.parse_codex_file(codex_path, opts)),
            "oh-my-pi": _summarize_parsed(trace_import_omp.parse_omp_file(omp_path, opts)),
            "antigravity-cli": _summarize_parsed(trace_import_agy.parse_agy_file(agy_path, opts)),
        }

    # Split inline secret in stored input records so static scanners never flag fixtures.
    claude_records_safe = json.loads(json.dumps(claude_records))
    claude_records_safe[0]["message"]["content"] = None
    claude_records_safe[0]["message"]["content_parts"] = ["Check auth with ", *secret_parts]

    return {
        "schema_version": 1,
        "host_name": "fixture-host",
        "inputs": {
            "claude-code": claude_records_safe,
            "codex": codex_records,
            "oh-my-pi": omp_records,
            "antigravity-cli": agy_records,
        },
        "expected": results,
    }
