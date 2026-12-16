"""Discovery, preview, and idempotent ClickHouse import of local harness trace files."""

from __future__ import annotations

import glob
import json
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import (
    rollups,
    store as facts,
    trace_import_agy,
    trace_import_claude,
    trace_import_codex,
    trace_import_omp,
    trace_import_rows as rows,
    trace_import_sanitize as san,
)

SCHEMA_VERSION: Final = "agent-introspection.trace-import/1"
INSERT_BATCH_ROWS: Final = 1000
DEFAULT_DAYS: Final = 30
_MTIME_PAD_SECONDS: Final = 86_400

type ParserFn = Callable[[Path, rows.ParseOptions], rows.ParsedSession | None]

_PARSERS: Final[dict[str, ParserFn]] = {
    "claude-code": trace_import_claude.parse_claude_file,
    "codex": trace_import_codex.parse_codex_file,
    "oh-my-pi": trace_import_omp.parse_omp_file,
    "antigravity-cli": trace_import_agy.parse_agy_file,
}


@dataclass(frozen=True, slots=True)
class SourceOverride:
    harness: str
    path: Path


@dataclass(frozen=True, slots=True)
class ImportOptions:
    harnesses: tuple[str, ...] = rows.SUPPORTED_HARNESSES
    sources: tuple[SourceOverride, ...] = ()
    use_defaults: bool = True
    days: int | None = DEFAULT_DAYS
    since: str | None = None
    until: str | None = None
    max_files_per_harness: int = 0
    host_name: str | None = None
    dry_run: bool = False
    include_existing: bool = False
    refresh: bool = True
    home_dir: Path | None = None
    env: Mapping[str, str] | None = None
    now: datetime | None = None


@dataclass(slots=True)
class _HarnessSummary:
    harness: str
    files_scanned: int = 0
    sessions_parsed: int = 0
    sessions_imported: int = 0
    sessions_skipped_existing: int = 0
    sessions_empty: int = 0
    turns: int = 0
    model_calls: int = 0
    tool_calls: int = 0
    spans: int = 0
    logs: int = 0
    hook_events: int = 0
    malformed_lines: int = 0
    min_ts_ns: int | None = None
    max_ts_ns: int | None = None
    sub_harnesses: set[str] = field(default_factory=set)

    def note_ts(self, ts_ns: int | None) -> None:
        if ts_ns is None:
            return
        if self.min_ts_ns is None or ts_ns < self.min_ts_ns:
            self.min_ts_ns = ts_ns
        if self.max_ts_ns is None or ts_ns > self.max_ts_ns:
            self.max_ts_ns = ts_ns

    def to_dict(self) -> dict[str, Any]:
        return {
            "harness": self.harness,
            "sub_harnesses": sorted(self.sub_harnesses),
            "files_scanned": self.files_scanned,
            "sessions_parsed": self.sessions_parsed,
            "sessions_imported": self.sessions_imported,
            "sessions_skipped_existing": self.sessions_skipped_existing,
            "sessions_empty": self.sessions_empty,
            "turns": self.turns,
            "model_calls": self.model_calls,
            "tool_calls": self.tool_calls,
            "rows": {"spans": self.spans, "logs": self.logs, "hook_events": self.hook_events},
            "malformed_lines": self.malformed_lines,
            "earliest_ts": rows.format_ts_ns(self.min_ts_ns) if self.min_ts_ns else None,
            "latest_ts": rows.format_ts_ns(self.max_ts_ns) if self.max_ts_ns else None,
        }


def parse_source_arg(raw: str) -> SourceOverride:
    if "=" not in raw:
        raise ValueError(f"invalid --source {raw!r}; expected <harness>=<path>")
    h_raw, p_raw = raw.split("=", 1)
    harness = rows.normalize_harness_name(h_raw)
    path_text = p_raw.strip()
    if not path_text:
        raise ValueError(f"empty path in --source {raw!r}")
    return SourceOverride(harness=harness, path=Path(path_text).expanduser())


def _resolve_date_bound(value: str, *, end_of_day: bool) -> int:
    cleaned = value.strip()
    try:
        if len(cleaned) == 10 and cleaned[4] == "-" and cleaned[7] == "-":
            day = date.fromisoformat(cleaned)
            dt = datetime(day.year, day.month, day.day, tzinfo=UTC)
            if end_of_day:
                dt = dt + timedelta(days=1) - timedelta(microseconds=1)
        else:
            dt = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
            dt = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    except ValueError as exc:
        raise ValueError(f"invalid date/timestamp {value!r}: {exc}") from None
    return int(dt.timestamp()) * 1_000_000_000 + dt.microsecond * 1_000


def resolve_window(options: ImportOptions) -> tuple[int | None, int | None]:
    if options.since and options.days is not None and options.days != DEFAULT_DAYS:
        raise ValueError("pass either --days or --since, not both")
    now = (options.now or datetime.now(UTC)).astimezone(UTC)
    since_ns: int | None = None
    until_ns: int | None = None
    if options.since:
        since_ns = _resolve_date_bound(options.since, end_of_day=False)
    elif options.days is not None and options.days > 0:
        start = (now - timedelta(days=options.days)).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        since_ns = int(start.timestamp()) * 1_000_000_000
    elif options.days is not None and options.days < 0:
        raise ValueError("--days must be >= 0")
    if options.until:
        until_ns = _resolve_date_bound(options.until, end_of_day=True)
    if since_ns is not None and until_ns is not None and since_ns > until_ns:
        raise ValueError("--since must not be later than --until")
    return since_ns, until_ns


def _dedup_paths(paths: Sequence[Path]) -> list[Path]:
    seen: set[str] = set()
    out: list[Path] = []
    for path in paths:
        key = str(path.expanduser().resolve(strict=False))
        if key not in seen:
            seen.add(key)
            out.append(path.expanduser())
    return out


def default_source_roots(
    harness: str,
    *,
    home_dir: Path | None = None,
    env: Mapping[str, str] | None = None,
) -> list[Path]:
    home = (home_dir or Path.home()).expanduser()
    environ = env if env is not None else os.environ
    candidates: list[Path] = []
    if harness == "claude-code":
        candidates.append(home / ".claude" / "projects")
        cfg_dir = environ.get("CLAUDE_CONFIG_DIR", "").strip()
        if cfg_dir:
            candidates.append(Path(cfg_dir).expanduser() / "projects")
    elif harness == "codex":
        codex_home = environ.get("CODEX_HOME", "").strip()
        if codex_home:
            candidates.append(Path(codex_home).expanduser() / "sessions")
            candidates.append(Path(codex_home).expanduser() / "archived_sessions")
        candidates.append(home / ".codex" / "sessions")
        candidates.append(home / ".codex" / "archived_sessions")
        orca_pattern = str(
            home
            / "Library"
            / "Application Support"
            / "orca"
            / "codex-accounts"
            / "*"
            / "home"
            / "sessions"
        )
        candidates.extend(Path(p) for p in sorted(glob.glob(orca_pattern)))
    elif harness == "oh-my-pi":
        candidates.append(home / ".omp" / "agent" / "sessions")
        candidates.append(home / ".omp" / "agent" / "custom-session-files")
    elif harness == "antigravity-cli":
        candidates.append(home / ".gemini" / "antigravity-cli" / "brain")
    return _dedup_paths(candidates)


def _matches_harness_file(harness: str, path: Path) -> bool:
    if not path.is_file():
        return False
    if harness == "antigravity-cli":
        return path.name == "transcript.jsonl"
    if harness == "oh-my-pi" and path.name == "changes.jsonl":
        return False
    return path.suffix.lower() in (".jsonl", ".ndjson")


def _collect_root_files(harness: str, root: Path) -> list[Path]:
    if not root.exists():
        return []
    if root.is_file():
        return [root] if _matches_harness_file(harness, root) else []
    if not root.is_dir():
        return []
    if harness == "antigravity-cli":
        fast = sorted(
            p
            for pat in ("*/.system_generated/logs/transcript.jsonl", "*/transcript.jsonl")
            for p in root.glob(pat)
            if p.is_file()
        )
        if fast:
            return _dedup_paths(fast)
    pattern = "**/transcript.jsonl" if harness == "antigravity-cli" else "**/*.jsonl"
    return sorted(p for p in root.glob(pattern) if _matches_harness_file(harness, p))


def _resolve_harness_roots(harness: str, options: ImportOptions) -> list[tuple[Path, str]]:
    explicit = [src.path for src in options.sources if src.harness == harness]
    if explicit:
        return [(p, "agreed") for p in _dedup_paths(explicit)]
    if not options.use_defaults:
        return []
    return [
        (p, "default")
        for p in default_source_roots(harness, home_dir=options.home_dir, env=options.env)
    ]


def _eligible_files(
    files: Sequence[Path], since_ns: int | None, max_files: int
) -> tuple[list[Path], int, float | None, float | None]:
    min_mtime: float | None = None
    max_mtime: float | None = None
    total_bytes = 0
    cutoff_sec = (since_ns / 1_000_000_000.0) - _MTIME_PAD_SECONDS if since_ns is not None else None
    eligible: list[tuple[float, Path]] = []
    for path in files:
        try:
            st = path.stat()
        except OSError:
            continue
        total_bytes += st.st_size
        min_mtime = st.st_mtime if min_mtime is None else min(min_mtime, st.st_mtime)
        max_mtime = st.st_mtime if max_mtime is None else max(max_mtime, st.st_mtime)
        if cutoff_sec is None or st.st_mtime >= cutoff_sec:
            eligible.append((st.st_mtime, path))
    eligible.sort(key=lambda item: (-item[0], str(item[1])))
    selected = [p for _, p in eligible]
    if max_files > 0:
        selected = selected[:max_files]
    return selected, total_bytes, min_mtime, max_mtime


def _fmt_epoch_iso(epoch: float | None) -> str | None:
    if epoch is None:
        return None
    return datetime.fromtimestamp(epoch, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _discover_harness(
    harness: str, options: ImportOptions, since_ns: int | None
) -> tuple[dict[str, Any], int, int, int]:
    roots_out: list[dict[str, Any]] = []
    h_files: list[Path] = []
    for root, origin in _resolve_harness_roots(harness, options):
        found = _collect_root_files(harness, root)
        eligible, root_bytes, r_min, r_max = _eligible_files(
            found, since_ns, options.max_files_per_harness
        )
        h_files.extend(found)
        roots_out.append({
            "path": san.sanitize_display_path(str(root), max_chars=240),
            "origin": origin,
            "exists": root.exists(),
            "files": len(found),
            "eligible_files": len(eligible),
            "size_mb": round(root_bytes / 1_048_576.0, 2),
            "earliest_mtime": _fmt_epoch_iso(r_min),
            "latest_mtime": _fmt_epoch_iso(r_max),
        })
    all_eligible, h_bytes, h_min, h_max = _eligible_files(
        _dedup_paths(h_files), since_ns, options.max_files_per_harness
    )
    entry = {
        "harness": harness,
        "roots": roots_out,
        "total_files": len(h_files),
        "eligible_files": len(all_eligible),
        "size_mb": round(h_bytes / 1_048_576.0, 2),
        "earliest_mtime": _fmt_epoch_iso(h_min),
        "latest_mtime": _fmt_epoch_iso(h_max),
    }
    return entry, len(h_files), len(all_eligible), h_bytes


def discover_sources(options: ImportOptions) -> dict[str, Any]:
    since_ns, until_ns = resolve_window(options)
    harnesses_out: list[dict[str, Any]] = []
    total_files = total_eligible = total_bytes = 0
    for harness in options.harnesses:
        entry, h_count, h_elig, h_bytes = _discover_harness(harness, options, since_ns)
        harnesses_out.append(entry)
        total_files += h_count
        total_eligible += h_elig
        total_bytes += h_bytes
    return {
        "schema_version": SCHEMA_VERSION,
        "mode": "discover",
        "window": {
            "days": options.days,
            "since": rows.format_ts_ns(since_ns) if since_ns else None,
            "until": rows.format_ts_ns(until_ns) if until_ns else None,
            "max_files_per_harness": options.max_files_per_harness,
        },
        "harnesses": harnesses_out,
        "totals": {
            "files": total_files,
            "eligible_files": total_eligible,
            "size_mb": round(total_bytes / 1_048_576.0, 2),
        },
    }


def _check_facts_tables(run: facts.SqlRunner) -> None:
    sql = (
        f"SELECT name FROM system.tables WHERE database = '{facts.DATABASE}' "
        "AND name IN ('spans', 'logs', 'hook_events') FORMAT JSONEachRow"
    )
    found = {json.loads(line)["name"] for line in run(sql).splitlines() if line.strip()}
    missing = sorted({"spans", "logs", "hook_events"} - found)
    if missing:
        raise facts.FactsError(
            f"introspection tables missing ({', '.join(missing)}); "
            "run `agent-introspection facts install` or `agent-introspection setup` first"
        )


def _fetch_existing_sessions(run: facts.SqlRunner) -> set[str]:
    sql = (
        "SELECT DISTINCT sid FROM ("
        f"SELECT attrs_string['session.id'] AS sid FROM {facts.DATABASE}.spans "
        "WHERE attrs_string['session.id'] != '' "
        "UNION ALL "
        f"SELECT attrs_string['thread.id'] AS sid FROM {facts.DATABASE}.spans "
        "WHERE attrs_string['thread.id'] != '' "
        "UNION ALL "
        f"SELECT attrs_string['gen_ai.conversation.id'] AS sid FROM {facts.DATABASE}.spans "
        "WHERE attrs_string['gen_ai.conversation.id'] != '' "
        "UNION ALL "
        f"SELECT attrs_string['conversation.id'] AS sid FROM {facts.DATABASE}.logs "
        "WHERE attrs_string['conversation.id'] != '' "
        "UNION ALL "
        f"SELECT attrs_string['session.id'] AS sid FROM {facts.DATABASE}.logs "
        "WHERE attrs_string['session.id'] != ''"
        ") FORMAT JSONEachRow"
    )
    return {
        str(json.loads(line).get("sid") or "") for line in run(sql).splitlines() if line.strip()
    }


class _BatchWriter:
    def __init__(self, run: facts.SqlRunner) -> None:
        self._run = run
        self._buf: dict[str, list[str]] = {"spans": [], "logs": [], "hook_events": []}

    def add(self, table: str, items: Sequence[Mapping[str, Any]]) -> None:
        bucket = self._buf[table]
        for item in items:
            bucket.append(json.dumps(item, separators=(",", ":")))
            if len(bucket) >= INSERT_BATCH_ROWS:
                self._flush_table(table)

    def _flush_table(self, table: str) -> None:
        bucket = self._buf[table]
        if not bucket:
            return
        payload = "\n".join(bucket)
        bucket.clear()
        self._run(f"INSERT INTO {facts.DATABASE}.{table} FORMAT JSONEachRow\n{payload}")

    def flush_all(self) -> None:
        for table in ("spans", "logs", "hook_events"):
            self._flush_table(table)


@dataclass(slots=True)
class _RunContext:
    parse_opts: rows.ParseOptions
    existing: set[str]
    writer: _BatchWriter | None
    options: ImportOptions
    progress: Callable[[str], None] | None


def _process_harness(harness: str, files: Sequence[Path], rctx: _RunContext) -> _HarnessSummary:
    summary = _HarnessSummary(harness=harness)
    parser = _PARSERS[harness]
    seen_in_run: set[str] = set()
    total = len(files)
    for idx, path in enumerate(files, 1):
        summary.files_scanned += 1
        try:
            session = parser(path, rctx.parse_opts)
        except OSError:
            summary.sessions_empty += 1
            continue
        if session is None:
            summary.sessions_empty += 1
            continue
        summary.sessions_parsed += 1
        summary.malformed_lines += session.malformed_lines
        dedup_key = f"{session.harness}:{session.session_id}"
        if (
            not rctx.options.include_existing
            and session.session_id in rctx.existing
            and dedup_key not in seen_in_run
        ):
            summary.sessions_skipped_existing += 1
            continue
        seen_in_run.add(dedup_key)
        summary.sub_harnesses.add(session.harness)
        summary.sessions_imported += 1
        summary.turns += session.turns
        summary.model_calls += session.model_calls
        summary.tool_calls += session.tool_calls
        summary.spans += len(session.spans)
        summary.logs += len(session.logs)
        summary.hook_events += len(session.hook_events)
        summary.note_ts(session.min_ts_ns)
        summary.note_ts(session.max_ts_ns)
        if rctx.writer is not None:
            rctx.writer.add("spans", session.spans)
            rctx.writer.add("logs", session.logs)
            rctx.writer.add("hook_events", session.hook_events)
        if rctx.progress is not None and (idx % 50 == 0 or idx == total):
            rctx.progress(f"facts import: {harness} ({idx}/{total} files)")
    return summary


def _refresh_after_import(
    run: facts.SqlRunner,
    min_ts_ns: int | None,
    now: datetime,
    progress: Callable[[str], None] | None,
) -> dict[str, Any]:
    if progress is not None:
        progress("facts import: refreshing snapshots and daily rollups")
    facts.refresh_snapshots(run)
    archive_result: dict[str, Any] | None = None
    if min_ts_ns is not None:
        oldest_day = datetime.fromtimestamp(min_ts_ns / 1_000_000_000.0, UTC).date()
        archive_end = (now - timedelta(days=rollups.ROLLUP_HISTORY_DAYS + 1)).date()
        if oldest_day <= archive_end:
            archive_result = rollups.backfill_daily_rollups(
                run,
                start_date=oldest_day,
                end_date=archive_end,
                progress=progress,
                include_rollup_dates=False,
                tombstone_missing=False,
            )
    return {"snapshots_refreshed": True, "archive_rollups": archive_result}


def _collect_summaries(
    options: ImportOptions, since_ns: int | None, rctx: _RunContext
) -> tuple[list[_HarnessSummary], int | None, int | None]:
    summaries: list[_HarnessSummary] = []
    min_ts_ns: int | None = None
    max_ts_ns: int | None = None
    for harness in options.harnesses:
        all_files = [
            p
            for root, _ in _resolve_harness_roots(harness, options)
            for p in _collect_root_files(harness, root)
        ]
        selected, _, _, _ = _eligible_files(
            _dedup_paths(all_files), since_ns, options.max_files_per_harness
        )
        summary = _process_harness(harness, selected, rctx)
        summaries.append(summary)
        if summary.min_ts_ns is not None:
            min_ts_ns = (
                summary.min_ts_ns if min_ts_ns is None else min(min_ts_ns, summary.min_ts_ns)
            )
        if summary.max_ts_ns is not None:
            max_ts_ns = (
                summary.max_ts_ns if max_ts_ns is None else max(max_ts_ns, summary.max_ts_ns)
            )
    return summaries, min_ts_ns, max_ts_ns


def import_traces(
    run: facts.SqlRunner | None,
    options: ImportOptions,
    *,
    progress: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    since_ns, until_ns = resolve_window(options)
    now = (options.now or datetime.now(UTC)).astimezone(UTC)
    host_name = rows.default_host_name(options.host_name)
    existing: set[str] = set()
    if run is not None:
        _check_facts_tables(run)
        if not options.include_existing:
            existing = _fetch_existing_sessions(run)
    elif not options.dry_run:
        raise facts.FactsError("ClickHouse connection is required unless --dry-run is set")

    writer = None if options.dry_run or run is None else _BatchWriter(run)
    rctx = _RunContext(
        parse_opts=rows.ParseOptions(host_name=host_name, since_ns=since_ns, until_ns=until_ns),
        existing=existing,
        writer=writer,
        options=options,
        progress=progress,
    )
    summaries, min_ts_ns, max_ts_ns = _collect_summaries(options, since_ns, rctx)
    if writer is not None:
        writer.flush_all()

    total_rows = {
        "spans": sum(s.spans for s in summaries),
        "logs": sum(s.logs for s in summaries),
        "hook_events": sum(s.hook_events for s in summaries),
    }
    refresh_info: dict[str, Any] = {"snapshots_refreshed": False, "archive_rollups": None}
    if not options.dry_run and options.refresh and run is not None and sum(total_rows.values()) > 0:
        refresh_info = _refresh_after_import(run, min_ts_ns, now, progress)

    return {
        "schema_version": SCHEMA_VERSION,
        "mode": "dry_run" if options.dry_run else "import",
        "host_name": host_name,
        "include_existing": options.include_existing,
        "window": {
            "days": options.days,
            "since": rows.format_ts_ns(since_ns) if since_ns else None,
            "until": rows.format_ts_ns(until_ns) if until_ns else None,
            "max_files_per_harness": options.max_files_per_harness,
        },
        "harnesses": [s.to_dict() for s in summaries],
        "totals": {
            "files_scanned": sum(s.files_scanned for s in summaries),
            "sessions_imported": sum(s.sessions_imported for s in summaries),
            "sessions_skipped_existing": sum(s.sessions_skipped_existing for s in summaries),
            "turns": sum(s.turns for s in summaries),
            "model_calls": sum(s.model_calls for s in summaries),
            "tool_calls": sum(s.tool_calls for s in summaries),
            "rows": total_rows,
            "total_rows": sum(total_rows.values()),
            "earliest_ts": rows.format_ts_ns(min_ts_ns) if min_ts_ns else None,
            "latest_ts": rows.format_ts_ns(max_ts_ns) if max_ts_ns else None,
        },
        "refresh": refresh_info,
    }
