"""Offline ClickHouse SQL schema & execution smoke runner using ``clickhouse local``.

Zero Docker, zero daemon: initializes the full ``introspection`` DDL inside a temporary
directory, seeds minimal synthetic rows across all supported harnesses (including
subagents and safety events), and runs ``EXPLAIN`` + execution over:

- every view defined in ``003_views.sql``..``005_diagnostics.sql``
- every dashboard view/session/pipeline query exported from ``dashboard/server/``
- core ``diagnosis`` SQL builders (``filters``, ``attribution_guard``)
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from agent_introspection.diagnosis import attribution_guard, filters
from agent_introspection.facts import registry as facts_registry, schema, store
from checks import process
from checks.clickhouse_local_seeds import (
    SMOKE_HARNESSES as SMOKE_HARNESSES,
    build_seed_statements as build_seed_statements,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
SIGNOZ_STUB_PATH = REPO_ROOT / "tests" / "sandbox" / "signoz-stub.sql"

_DEFINER_RE = re.compile(
    r"\bDEFINER\s*=\s*CURRENT_USER\s+SQL\s+SECURITY\s+DEFINER\b",
    re.IGNORECASE,
)
_REFRESH_MV_RE = re.compile(
    r"^\s*CREATE\s+(?:OR\s+REPLACE\s+)?MATERIALIZED\s+VIEW\b[\s\S]*?\bREFRESH\b",
    re.IGNORECASE,
)
_VIEW_NAME_RE = re.compile(
    r"CREATE\s+OR\s+REPLACE\s+VIEW\s+(introspection\.[A-Za-z0-9_]+)\b",
    re.IGNORECASE,
)
_PLACEHOLDER_RE = re.compile(r"\{([A-Za-z0-9_]+):([^}]+)\}")
_TRAILING_FORMAT_RE = re.compile(r"\s+FORMAT\s+[A-Za-z0-9_]+\s*;?\s*$", re.IGNORECASE)
_JSON_EACH_ROW_RE = re.compile(r"\bFORMAT\s+JSONEachRow\b", re.IGNORECASE)

_DASHBOARD_EXPORTER_JS = r"""
import { ANALYTICAL_VIEWS } from "./dashboard/src/contracts.ts";
import {
  FACET_QUERIES,
  SESSION_BOUNDS_QUERY,
  SESSION_CALLS_PAGE_QUERIES,
  SESSION_PREDATES_SNAPSHOT_QUERY,
  SESSION_QUERIES,
  SESSION_SAFETY_PAGE_QUERIES,
  SESSION_SIGNALS_PAGE_QUERIES,
  viewQueriesFor,
} from "./dashboard/server/views.ts";
import {
  JEV_JUDGMENTS,
  JEV_RUBRIC_VERSIONS,
  PARITY,
  SANITIZATION_BY_HARNESS,
  recombinationQueries,
} from "./dashboard/server/pipeline.ts";

const out = {};
for (const viewId of ANALYTICAL_VIEWS) {
  for (const mode of ["calendar", "active"]) {
    for (const [key, sql] of Object.entries(viewQueriesFor(viewId, mode))) {
      out[`view:${viewId}:${mode}:${key}`] = sql;
    }
  }
}
for (const [key, sql] of Object.entries(FACET_QUERIES)) out[`facet:${key}`] = sql;
for (const [key, sql] of Object.entries(SESSION_QUERIES)) out[`session:${key}`] = sql;
out["session:bounds"] = SESSION_BOUNDS_QUERY;
out["session:predates_snapshot"] = SESSION_PREDATES_SNAPSHOT_QUERY;
for (const [key, sql] of Object.entries(SESSION_CALLS_PAGE_QUERIES)) {
  out[`session_calls_page:${key}`] = sql;
}
for (const [key, sql] of Object.entries(SESSION_SIGNALS_PAGE_QUERIES)) {
  out[`session_signals_page:${key}`] = sql;
}
for (const [key, sql] of Object.entries(SESSION_SAFETY_PAGE_QUERIES)) {
  out[`session_safety_page:${key}`] = sql;
}
out["view:pipeline:parity"] = PARITY;
out["view:pipeline:sanitization_by_harness"] = SANITIZATION_BY_HARNESS;
out["view:pipeline:jev_rubric_versions"] = JEV_RUBRIC_VERSIONS;
out["view:pipeline:jev_judgments"] = JEV_JUDGMENTS;
for (const [key, sql] of Object.entries(recombinationQueries())) {
  out[`view:pipeline:recomb:${key}`] = sql;
}
console.log(JSON.stringify(out));
"""


@dataclass(frozen=True)
class SmokeFailure:
    name: str
    stage: str
    error: str
    sql_preview: str


@dataclass(frozen=True)
class SmokeReport:
    skipped: bool
    skip_reason: str = ""
    ddl_statements: int = 0
    seed_statements: int = 0
    queries_checked: int = 0
    failures: tuple[SmokeFailure, ...] = ()

    @property
    def passed(self) -> bool:
        return not self.skipped and len(self.failures) == 0


@dataclass(frozen=True)
class SmokeConfig:
    require_binary: bool = False
    scope: str = "all"
    include_dashboard: bool = True
    explain_only: bool = False
    keep_dir: Path | None = None


SqlExec = Callable[[Path, str], None]
WhichFn = Callable[[str], str | None]


def find_clickhouse_local(which: WhichFn = shutil.which) -> list[str] | None:
    """Locate a standalone ``clickhouse local`` / ``clickhouse-local`` binary."""
    clickhouse_bin = which("clickhouse")
    if clickhouse_bin:
        return [clickhouse_bin, "local"]
    local_bin = which("clickhouse-local")
    return [local_bin] if local_bin else None


def _filter_local_statements(raw_statements: Sequence[str]) -> list[str]:
    out: list[str] = []
    for raw in raw_statements:
        for stmt in store.split_statements(raw):
            cleaned = _DEFINER_RE.sub("", stmt).strip()
            if cleaned and not _REFRESH_MV_RE.match(cleaned):
                out.append(cleaned)
    return out


def _signoz_stub_statements() -> list[str]:
    if not SIGNOZ_STUB_PATH.is_file():
        return []
    return _filter_local_statements([SIGNOZ_STUB_PATH.read_text(encoding="utf-8")])


def _snapshot_ddl_for_view_file(views_file: str) -> list[str]:
    raw = [
        stmt
        for snap in schema.SNAPSHOTS
        if snap.views_file == views_file
        for stmt in schema.snapshot_statements(snap)
    ]
    return _filter_local_statements(raw)


def build_ddl_statements() -> list[str]:
    """Assemble full offline ClickHouse DDL in dependency order."""
    registry = facts_registry.load_registry()
    harnesses = facts_registry.enabled_harnesses(registry, None)
    primary_views, *dependent_views = schema.VIEW_FILES

    statements: list[str] = []
    statements.extend(_signoz_stub_statements())
    statements.extend(_filter_local_statements([facts_registry._sql("001_tables.sql")]))
    statements.extend(_filter_local_statements([facts_registry._sql("002_registry.sql")]))
    statements.extend(
        _filter_local_statements(facts_registry.registry_statements(registry, harnesses))
    )
    statements.extend(_filter_local_statements([schema.render_view_sql(primary_views)]))
    statements.extend(_snapshot_ddl_for_view_file(primary_views))
    statements.extend(_filter_local_statements(store.session_buckets_cache_statements()))
    for view_file in dependent_views:
        statements.extend(_filter_local_statements([schema.render_view_sql(view_file)]))
        statements.extend(_snapshot_ddl_for_view_file(view_file))
    statements.extend(_filter_local_statements([facts_registry._sql("006_rollups.sql")]))
    statements.extend(_filter_local_statements(facts_registry.route_check_statements(registry)))
    return statements


def extract_view_names() -> list[str]:
    """Return every ``introspection.<view>`` defined in 003..005 SQL files."""
    seen: list[str] = []
    for view_file in schema.VIEW_FILES:
        rendered = schema.render_view_sql(view_file)
        for match in _VIEW_NAME_RE.finditer(rendered):
            name = match.group(1)
            if name not in seen:
                seen.append(name)
    return seen


def default_placeholders(now: datetime | None = None) -> dict[str, str]:
    """Default ClickHouse literal values for typed dashboard query parameters."""
    ref = (now or datetime.now(UTC)).astimezone(UTC)
    start_str = (ref - timedelta(days=30)).strftime("%Y-%m-%d %H:%M:%S.000")
    end_str = (ref + timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S.000")
    return {
        "start": f"toDateTime64('{start_str}', 3, 'UTC')",
        "end": f"toDateTime64('{end_str}', 3, 'UTC')",
        "harness": "'claude-code'",
        "project_bucket": "''",
        "bucket_class": "'code_generation'",
        "include_unattributed": "'0'",
        "session": "'smoke-claude-code-root'",
        "limit": "toUInt32(50)",
        "offset": "toUInt32(0)",
        "after_ts": "''",
        "before_ts": "''",
        "event_family": "''",
        "exposure_tier": "'all'",
        "outcome": "''",
        "signal_type": "''",
        "task_id": "''",
        "turn_id": "''",
    }


def _fallback_literal(ch_type: str) -> str:
    lowered = ch_type.strip().lower()
    if lowered.startswith("datetime64"):
        return "now64(3)"
    if lowered.startswith("datetime"):
        return "now()"
    if lowered.startswith("date"):
        return "today()"
    if lowered.startswith(("uint", "int")):
        return "0"
    if lowered.startswith("float"):
        return "0.0"
    return "''"


def substitute_placeholders(
    sql: str,
    values: Mapping[str, str] | None = None,
    *,
    now: datetime | None = None,
) -> str:
    """Replace ClickHouse ``{name:Type}`` parameter placeholders with typed SQL literals."""
    table = dict(default_placeholders(now))
    if values:
        table.update(values)

    def _replace(match: re.Match[str]) -> str:
        name, ch_type = match.group(1), match.group(2)
        return table.get(name, _fallback_literal(ch_type))

    return _PLACEHOLDER_RE.sub(_replace, sql)


def strip_trailing_format(sql: str) -> str:
    return _TRAILING_FORMAT_RE.sub("", sql.strip()).rstrip(";").strip()


def extract_dashboard_queries(
    repo_root: Path = REPO_ROOT,
    *,
    bun_bin: str = "bun",
) -> dict[str, str]:
    """Export all dashboard view, facet, session, and pipeline queries via ``bun -e``."""
    proc = process.run_command(
        [bun_bin, "-e", _DASHBOARD_EXPORTER_JS],
        cwd=repo_root,
        timeout_seconds=30.0,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"dashboard query exporter failed (exit {proc.returncode}): {proc.stderr.strip()}"
        )
    loaded = json.loads(proc.stdout)
    if not isinstance(loaded, dict):
        raise RuntimeError("dashboard query exporter did not return a JSON object")
    return {str(k): str(v) for k, v in loaded.items()}


def build_diagnosis_queries() -> dict[str, str]:
    """Build representative SQL queries from ``agent_introspection.diagnosis``."""
    default_spec = filters._FilterSpec(days=14)
    harness_spec = filters._FilterSpec(days=14, harness="claude-code")
    unattr_spec = filters._FilterSpec(days=14, include_unattributed=True)
    model_where = filters._model_call_where(
        14, harness="claude-code", model="", database="introspection"
    )
    return {
        "diagnosis:task_where:default": (
            "SELECT count() FROM introspection.task_diagnostics_snapshot "
            f"WHERE {filters._task_where(default_spec)}"
        ),
        "diagnosis:task_where:harness": (
            "SELECT count() FROM introspection.task_diagnostics_snapshot "
            f"WHERE {filters._task_where(harness_spec, structural_clean=True)}"
        ),
        "diagnosis:task_where:unattributed": (
            "SELECT count() FROM introspection.task_diagnostics_snapshot "
            f"WHERE {filters._task_where(unattr_spec)}"
        ),
        "diagnosis:rollup_where:default": (
            "SELECT count() FROM introspection.daily_anchor_rollups FINAL "
            f"WHERE {filters._rollup_where(default_spec)}"
        ),
        "diagnosis:rollup_where:harness": (
            "SELECT count() FROM introspection.daily_anchor_rollups FINAL "
            f"WHERE {filters._rollup_where(harness_spec)}"
        ),
        "diagnosis:tool_where:default": (
            "SELECT count() FROM introspection.tool_calls_snapshot "
            f"WHERE {filters._tool_where(default_spec)}"
        ),
        "diagnosis:model_call_where:default": (
            f"SELECT count() FROM introspection.model_calls_snapshot WHERE {model_where}"
        ),
        "diagnosis:attribution_guard:all": attribution_guard._attribution_sql(
            "introspection", 14, ""
        ),
        "diagnosis:attribution_guard:harness": attribution_guard._attribution_sql(
            "introspection", 14, "claude-code"
        ),
    }


def collect_smoke_queries(
    *,
    scope: str = "all",
    include_dashboard: bool = True,
    dashboard_extractor: Callable[[], dict[str, str]] | None = None,
    now: datetime | None = None,
) -> list[tuple[str, str]]:
    """Collect deduplicated ``(name, executable_sql)`` pairs to validate."""
    queries: list[tuple[str, str]] = []
    if scope in ("all", "views"):
        queries.extend((f"view:{v}", f"SELECT * FROM {v} LIMIT 5") for v in extract_view_names())
    if scope in ("all", "dashboard") and include_dashboard:
        raw_dash = (
            dashboard_extractor()
            if dashboard_extractor is not None
            else extract_dashboard_queries()
        )
        seen_sql: set[str] = set()
        for name, raw_sql in raw_dash.items():
            resolved = strip_trailing_format(substitute_placeholders(raw_sql, now=now))
            if resolved not in seen_sql:
                seen_sql.add(resolved)
                queries.append((name, resolved))
    if scope in ("all", "diagnosis"):
        queries.extend(
            (name, strip_trailing_format(sql)) for name, sql in build_diagnosis_queries().items()
        )
    return queries


def make_subprocess_executor(binary_cmd: Sequence[str]) -> SqlExec:
    """Create a ``SqlExec`` callback that runs ``clickhouse local --path <dir> --multiquery``."""
    base_cmd = list(binary_cmd)

    def _execute(db_dir: Path, sql: str) -> None:
        proc = subprocess.run(
            [*base_cmd, "--path", str(db_dir), "--multiquery"],
            input=sql,
            env=process.isolated_environment(),
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout).strip() or f"exit code {proc.returncode}"
            raise RuntimeError(err)

    return _execute


def _preview_sql(sql: str, limit: int = 160) -> str:
    compact = " ".join(sql.split())
    return compact if len(compact) <= limit else f"{compact[:limit]}..."


def format_multiquery_batch(statements: Sequence[str]) -> str:
    """Join SQL statements into a ClickHouse ``--multiquery`` script."""
    parts: list[str] = []
    for raw_stmt in statements:
        stmt = raw_stmt.strip()
        if not stmt:
            continue
        if _JSON_EACH_ROW_RE.search(stmt):
            parts.append(f"{stmt}\n\n")
        elif clean := stmt.rstrip(";").rstrip():
            parts.append(f"{clean};\n")
    return "".join(parts)


def _run_labeled_batch(
    executor: SqlExec,
    db_dir: Path,
    items: Sequence[tuple[str, str]],
    stage: str,
    render: Callable[[str], str] | None = None,
) -> tuple[list[tuple[str, str]], list[SmokeFailure]]:
    if not items:
        return [], []
    to_sql = render or (lambda sql: sql)
    try:
        executor(db_dir, format_multiquery_batch([to_sql(sql) for _, sql in items]))
        return list(items), []
    except RuntimeError as batch_exc:
        passed: list[tuple[str, str]] = []
        failures: list[SmokeFailure] = []
        for name, sql in items:
            try:
                executor(db_dir, to_sql(sql))
            except RuntimeError as exc:
                failures.append(SmokeFailure(name, stage, str(exc), _preview_sql(sql)))
            else:
                passed.append((name, sql))
        if not failures:
            failures.append(SmokeFailure(stage, stage, str(batch_exc), _preview_sql(items[0][1])))
        return passed, failures


def validate_queries(
    executor: SqlExec,
    db_dir: Path,
    queries: Sequence[tuple[str, str]],
    *,
    explain_only: bool = False,
) -> list[SmokeFailure]:
    """Run ``EXPLAIN`` (and optional execution) in batches with per-query fallback."""
    cleaned = [(name, strip_trailing_format(sql)) for name, sql in queries]
    passed, explain_failures = _run_labeled_batch(
        executor, db_dir, cleaned, "explain", lambda sql: f"EXPLAIN {sql}"
    )
    if explain_only or not passed:
        return explain_failures
    _, exec_failures = _run_labeled_batch(
        executor, db_dir, passed, "execute", lambda sql: f"{sql} FORMAT Null"
    )
    return [*explain_failures, *exec_failures]


def _run_batch(
    executor: SqlExec, db_dir: Path, statements: Sequence[str], stage: str
) -> list[SmokeFailure]:
    items = [
        (f"{stage}[{idx}]", stmt)
        for idx, raw_stmt in enumerate(statements, start=1)
        if (stmt := raw_stmt.strip())
    ]
    return _run_labeled_batch(executor, db_dir, items, stage)[1]


def _run_in_dir(
    executor: SqlExec,
    db_dir: Path,
    config: SmokeConfig,
    dashboard_extractor: Callable[[], dict[str, str]] | None,
) -> SmokeReport:
    ddl = build_ddl_statements()
    ddl_failures = _run_batch(executor, db_dir, ddl, "ddl")
    if ddl_failures:
        return SmokeReport(skipped=False, ddl_statements=len(ddl), failures=tuple(ddl_failures))

    seeds = build_seed_statements()
    seed_failures = _run_batch(executor, db_dir, seeds, "seed")
    if seed_failures:
        return SmokeReport(
            skipped=False,
            ddl_statements=len(ddl),
            seed_statements=len(seeds),
            failures=tuple(seed_failures),
        )

    queries = collect_smoke_queries(
        scope=config.scope,
        include_dashboard=config.include_dashboard,
        dashboard_extractor=dashboard_extractor,
    )
    failures = validate_queries(executor, db_dir, queries, explain_only=config.explain_only)
    return SmokeReport(
        skipped=False,
        ddl_statements=len(ddl),
        seed_statements=len(seeds),
        queries_checked=len(queries),
        failures=tuple(failures),
    )


def run_smoke(
    config: SmokeConfig | None = None,
    *,
    which: WhichFn = shutil.which,
    executor: SqlExec | None = None,
    dashboard_extractor: Callable[[], dict[str, str]] | None = None,
) -> SmokeReport:
    """Execute the offline ``clickhouse local`` smoke suite."""
    cfg = config or SmokeConfig()
    if executor is None:
        binary_cmd = find_clickhouse_local(which)
        if binary_cmd is None:
            reason = (
                "clickhouse local binary not found "
                "(install via `brew install clickhouse` or run inside ci-gate container)"
            )
            if cfg.require_binary:
                return SmokeReport(
                    skipped=False,
                    failures=(SmokeFailure("binary", "preflight", reason, ""),),
                )
            return SmokeReport(skipped=True, skip_reason=reason)
        executor = make_subprocess_executor(binary_cmd)

    if cfg.keep_dir is not None:
        cfg.keep_dir.mkdir(parents=True, exist_ok=True)
        return _run_in_dir(executor, cfg.keep_dir, cfg, dashboard_extractor)
    with tempfile.TemporaryDirectory(prefix="ch-local-smoke-") as tmp:
        return _run_in_dir(executor, Path(tmp), cfg, dashboard_extractor)


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Offline clickhouse local SQL smoke runner.")
    parser.add_argument("--require-binary", action="store_true", help="Fail if binary is missing.")
    parser.add_argument("--explain-only", action="store_true", help="Run EXPLAIN only.")
    parser.add_argument("--skip-dashboard", action="store_true", help="Skip dashboard queries.")
    parser.add_argument("--only", choices=("all", "views", "dashboard", "diagnosis"), default="all")
    parser.add_argument("--keep-dir", type=Path, default=None, help="Persistent DB directory.")
    return parser.parse_args(argv)


def main(
    argv: Sequence[str] | None = None,
    *,
    which: WhichFn = shutil.which,
    executor: SqlExec | None = None,
    dashboard_extractor: Callable[[], dict[str, str]] | None = None,
) -> int:
    args = _parse_args(argv)
    cfg = SmokeConfig(
        require_binary=args.require_binary,
        scope=args.only,
        include_dashboard=not args.skip_dashboard,
        explain_only=args.explain_only,
        keep_dir=args.keep_dir,
    )
    report = run_smoke(cfg, which=which, executor=executor, dashboard_extractor=dashboard_extractor)
    if report.skipped:
        print(f"checks.clickhouse_local_smoke: SKIP ({report.skip_reason})")
        return 0
    if not report.passed:
        for item in report.failures:
            print(
                f"FAIL [{item.stage}] {item.name}: {item.error}\n  SQL: {item.sql_preview}",
                file=sys.stderr,
            )
        return 2 if any(f.stage == "preflight" for f in report.failures) else 1
    print(
        f"checks.clickhouse_local_smoke: OK "
        f"({report.ddl_statements} DDL, {report.seed_statements} seed, "
        f"{report.queries_checked} queries checked)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
