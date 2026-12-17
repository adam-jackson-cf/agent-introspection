"""Generate or verify the language-agnostic Stage 1 golden fixture corpus."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from tests.migration._corpus_analytics import (
    build_ast_and_git_corpus,
    build_error_clustering_corpus,
    build_trace_import_corpus,
)
from tests.migration._corpus_foundation import (
    build_command_shape_buckets_corpus,
    build_config_toml_corpus,
    build_redact_egress_corpus,
    build_stats_trends_corpus,
)
from tests.support.repo_paths import REPO_ROOT

CORPUS_DIR = REPO_ROOT / "tests" / "fixtures" / "migration"

SUITES: dict[str, Callable[[], dict[str, Any]]] = {
    "redact_egress.json": build_redact_egress_corpus,
    "stats_trends.json": build_stats_trends_corpus,
    "command_shape_buckets.json": build_command_shape_buckets_corpus,
    "config_toml.json": build_config_toml_corpus,
    "error_clustering.json": build_error_clustering_corpus,
    "ast_and_git.json": build_ast_and_git_corpus,
    "trace_import.json": build_trace_import_corpus,
}


def render_suite(name: str) -> str:
    payload = SUITES[name]()
    return json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def check_corpus(corpus_dir: Path = CORPUS_DIR) -> list[str]:
    problems: list[str] = []
    for name in sorted(SUITES):
        path = corpus_dir / name
        expected = render_suite(name)
        if not path.is_file():
            problems.append(f"missing fixture: {path}")
            continue
        actual = path.read_text(encoding="utf-8")
        if actual != expected:
            problems.append(f"fixture drift: {path} (run generate_corpus.py --write)")
    return problems


def write_corpus(corpus_dir: Path = CORPUS_DIR) -> list[Path]:
    corpus_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for name in sorted(SUITES):
        path = corpus_dir / name
        path.write_text(render_suite(name), encoding="utf-8")
        written.append(path)
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate or verify Stage 1 golden fixtures")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true", help="Write fixtures from Python oracle")
    mode.add_argument("--check", action="store_true", help="Verify fixtures match Python oracle")
    args = parser.parse_args(argv)
    if args.write:
        written = write_corpus()
        print(f"Wrote {len(written)} golden fixture suites under {CORPUS_DIR}")
        return 0
    problems = check_corpus()
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    print(f"Verified {len(SUITES)} golden fixture suites under {CORPUS_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
