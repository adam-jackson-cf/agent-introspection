from __future__ import annotations

import re
import sys
from collections.abc import Iterator
from pathlib import Path

DASHBOARD_SQL_FILES = (
    Path("dashboard/server/views.ts"),
    Path("dashboard/server/pipeline.ts"),
)
DIAGNOSIS_DIR = Path("src/agent_introspection/diagnosis")
FACTS_SQL_DIR = Path("src/agent_introspection/facts/sql")

_LEGACY_RE = re.compile(
    r"\b(?:task_labels|clean_completion|quick_follow_up|session_project|project_root)\b"
    r"|\bhook_rows\s+FINAL\b"
)
_COMPACTION_DOUBLE_RE = re.compile(
    r"\b(?:r\.)?compaction_count\s*\+\s*(?:r\.)?inferred_compaction_count\b"
)
_RAW_TOOL_FAIL_RATE_RE = re.compile(
    r"failed_tool_calls\s*\)\s*/\s*(?:nullIf\s*\(\s*)?sum\s*\(\s*(?:r\.)?tool_calls\b",
    re.IGNORECASE,
)
_RMT_TABLE_RE = re.compile(
    r"\bFROM\s+introspection\.(spans|logs|hook_events|canonical_events)\b(?!\s+(?:AS\s+\w+\s+)?FINAL\b)(?!\s+FINAL\b)",
    re.IGNORECASE,
)
_BACKTICK_SQL_RE = re.compile(r"`([^`]{40,})`", re.DOTALL)
_COUNTING_AGG_RE = re.compile(r"\b(?:count|countIf|sum|sumIf)\s*\(", re.IGNORECASE)
_SESSION_BUCKETS_CACHE_SELECT_HARNESS_RE = re.compile(
    r"\bSELECT\b"
    r"(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?"
    r"\bharness\b"
    r"(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?"
    r"\bFROM\s+(?:[\w${}.]+\.)?session_buckets_cache\b",
    re.IGNORECASE,
)
_SESSION_BUCKETS_CACHE_QUALIFIED_HARNESS_RE = re.compile(
    r"\bsession_buckets_cache\.harness\b",
    re.IGNORECASE,
)
_SQL_KEYWORDS = frozenset({
    "WHERE",
    "ON",
    "INNER",
    "LEFT",
    "RIGHT",
    "FULL",
    "CROSS",
    "JOIN",
    "GROUP",
    "ORDER",
    "LIMIT",
    "HAVING",
    "UNION",
    "SETTINGS",
    "FORMAT",
    "FINAL",
    "PREWHERE",
    "GLOBAL",
    "ANY",
    "ALL",
    "AND",
    "OR",
    "AS",
    "SELECT",
    "FROM",
})
_SESSION_BUCKETS_CACHE_ALIAS_RE = re.compile(
    r"\b(?:[\w${}.]+\.)?session_buckets_cache\b(?:\s+FINAL)?(?:\s+AS)?\s+([A-Za-z_]\w*)\b",
    re.IGNORECASE,
)


def _line_no(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _has_allow(text: str, pos: int, rule: str) -> bool:
    start = max(0, text.rfind("\n", 0, max(0, pos - 200)))
    end = text.find("\n", pos)
    snippet = text[start : len(text) if end < 0 else end]
    return f"sql-lint: allow({rule})" in snippet


def _sql_block_bounds(text: str, pos: int) -> tuple[int, int]:
    start = max(text.rfind("`", 0, pos), text.rfind(";", 0, pos)) + 1
    end_candidates = [idx for idx in (text.find("`", pos), text.find(";", pos)) if idx >= 0]
    end = min(end_candidates) if end_candidates else len(text)
    return start, end


def _check_session_buckets_cache_harness(path: Path, text: str) -> Iterator[str]:
    reported_lines: set[int] = set()
    for match in _SESSION_BUCKETS_CACHE_SELECT_HARNESS_RE.finditer(text):
        line = _line_no(text, match.start())
        if line in reported_lines or _has_allow(
            text, match.start(), "session-buckets-cache-schema"
        ):
            continue
        reported_lines.add(line)
        yield (
            f"{path}:{line}: "
            "introspection.session_buckets_cache has no harness column "
            "(only session_id, project_bucket, bucket_class)"
        )
    for match in _SESSION_BUCKETS_CACHE_QUALIFIED_HARNESS_RE.finditer(text):
        line = _line_no(text, match.start())
        if line in reported_lines or _has_allow(
            text, match.start(), "session-buckets-cache-schema"
        ):
            continue
        reported_lines.add(line)
        yield (
            f"{path}:{line}: "
            "introspection.session_buckets_cache has no harness column "
            "(only session_id, project_bucket, bucket_class)"
        )
    for match in _SESSION_BUCKETS_CACHE_ALIAS_RE.finditer(text):
        alias = match.group(1)
        if alias.upper() in _SQL_KEYWORDS:
            continue
        block_start, block_end = _sql_block_bounds(text, match.start())
        block = text[block_start:block_end]
        alias_harness = re.search(rf"\b{re.escape(alias)}\.harness\b", block)
        if alias_harness is None:
            continue
        abs_pos = block_start + alias_harness.start()
        line = _line_no(text, abs_pos)
        if line in reported_lines or _has_allow(text, abs_pos, "session-buckets-cache-schema"):
            continue
        reported_lines.add(line)
        yield (
            f"{path}:{line}: "
            f"alias {alias!r} for introspection.session_buckets_cache has no harness column "
            "(only session_id, project_bucket, bucket_class)"
        )


def _check_common_patterns(path: Path, text: str) -> Iterator[str]:
    for match in _COMPACTION_DOUBLE_RE.finditer(text):
        if not _has_allow(text, match.start(), "no-compaction-double-count"):
            yield (
                f"{path}:{_line_no(text, match.start())}: "
                "compaction_count already includes inferred_compaction_count "
                "(no-compaction-double-count)"
            )
    for match in _RAW_TOOL_FAIL_RATE_RE.finditer(text):
        if not _has_allow(text, match.start(), "explicit-outcome-den"):
            yield (
                f"{path}:{_line_no(text, match.start())}: "
                "divide failed_tool_calls by explicit_outcome_calls/EXPLICIT_OUTCOME_DEN, "
                "not tool_calls"
            )
    yield from _check_session_buckets_cache_harness(path, text)


def _check_dashboard_views(path: Path, text: str) -> Iterator[str]:
    for match in _LEGACY_RE.finditer(text):
        if not _has_allow(text, match.start(), "no-legacy-sql"):
            yield (
                f"{path}:{_line_no(text, match.start())}: "
                f"legacy facts identifier {match.group(0)!r} forbidden in dashboard SQL"
            )
    for match in _BACKTICK_SQL_RE.finditer(text):
        body = match.group(1)
        if "task_diagnostics_snapshot" not in body:
            continue
        if "is_subagent" in body or "inSessionWindow" in body or "session_id" in body:
            continue
        if _has_allow(text, match.start(), "subagent-guard"):
            continue
        yield (
            f"{path}:{_line_no(text, match.start())}: "
            "query on task_diagnostics_snapshot must filter or handle is_subagent (subagent-guard)"
        )


def _check_dashboard_pipeline(path: Path, text: str) -> Iterator[str]:
    for match in _LEGACY_RE.finditer(text):
        if not _has_allow(text, match.start(), "no-legacy-sql"):
            yield (
                f"{path}:{_line_no(text, match.start())}: "
                f"legacy facts identifier {match.group(0)!r} forbidden in pipeline SQL"
            )
    for match in _RMT_TABLE_RE.finditer(text):
        if _has_allow(text, match.start(), "replacing-merge-tree-final"):
            continue
        # max(ts) and SELECT DISTINCT are duplicate-invariant; only count/sum inflate without FINAL.
        window = text[max(0, match.start() - 400) : match.start()]
        last_select = window.rfind("SELECT")
        select_head = window[last_select:] if last_select >= 0 else window
        if not _COUNTING_AGG_RE.search(select_head):
            continue
        yield (
            f"{path}:{_line_no(text, match.start())}: "
            f"counting query on ReplacingMergeTree table introspection.{match.group(1)} "
            "must use FINAL"
        )
    const_re = re.compile(r"(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*`([^`]+)`", re.DOTALL)
    for match in const_re.finditer(text):
        name, body = match.group(1), match.group(2)
        if name.endswith("_CTES") or "UNION ALL" not in body or "ORDER BY" in body:
            continue
        if _has_allow(text, match.start(), "union-all-order-by"):
            continue
        yield (
            f"{path}:{_line_no(text, match.start())}: "
            f"pipeline SQL constant {name} uses UNION ALL without an outer ORDER BY"
        )


def _lint_file(path: Path) -> Iterator[str]:
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    yield from _check_common_patterns(path, text)
    if path == Path("dashboard/server/views.ts"):
        yield from _check_dashboard_views(path, text)
    elif path == Path("dashboard/server/pipeline.ts"):
        yield from _check_dashboard_pipeline(path, text)


def _default_paths() -> list[Path]:
    paths: list[Path] = list(DASHBOARD_SQL_FILES)
    if DIAGNOSIS_DIR.is_dir():
        paths.extend(sorted(DIAGNOSIS_DIR.glob("*.py")))
    if FACTS_SQL_DIR.is_dir():
        paths.extend(sorted(FACTS_SQL_DIR.glob("*.sql")))
    return paths


def check_paths(paths: list[Path]) -> list[str]:
    return [v for path in paths for v in _lint_file(path)]


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    paths = [Path(arg) for arg in args] if args else _default_paths()
    violations = check_paths(paths)
    if violations:
        print("\n".join(violations), file=sys.stderr)
    else:
        print(f"checks.sql_lint: {len(paths)} files, 0 violations")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
