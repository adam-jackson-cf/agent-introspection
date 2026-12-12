from __future__ import annotations

import json
import os
import shutil
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import store as facts
from agent_introspection.foundation import config, config_writers

SCHEMA_VERSION: Final = "agent-introspection.facts-backup/1"
BACKUP_FORMAT: Final = "JSONEachRow"
MANIFEST_NAME: Final = "manifest.json"
DEFAULT_RETENTION_DAYS: Final = 90
DEFAULT_MAX_AGE_DAYS: Final = 30
INSERT_BATCH_SIZE: Final = 1000
_ISO_UTC: Final = "%Y-%m-%dT%H:%M:%SZ"
_CH_DATETIME: Final = "%Y-%m-%d %H:%M:%S"


class BackupError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class BackupTable:
    name: str
    time_column: str
    precision: int


BACKUP_TABLES: Final[tuple[BackupTable, ...]] = (
    BackupTable("spans", "ts", 9),
    BackupTable("logs", "ts", 9),
    BackupTable("hook_events", "occurred_at", 6),
    BackupTable("prompt_labels", "ts", 9),
)
_KNOWN_TABLES: Final[frozenset[str]] = frozenset(table.name for table in BACKUP_TABLES)


@dataclass(frozen=True, slots=True)
class _ManifestTable:
    name: str
    file: str
    rows: int


@dataclass(frozen=True, slots=True)
class _LoadedManifest:
    schema_version: str
    created_at: datetime
    cutoff_utc: datetime
    tables: tuple[_ManifestTable, ...]


def default_backup_dir() -> Path:
    return config.data_dir() / "backups"


def export_query(table: BackupTable, cutoff: datetime) -> str:
    cutoff_sql = cutoff.astimezone(UTC).strftime(_CH_DATETIME)
    return (
        f"SELECT * FROM {facts.DATABASE}.{table.name} FINAL "
        f"WHERE {table.time_column} < toDateTime64('{cutoff_sql}', {table.precision}, 'UTC') "
        f"FORMAT {BACKUP_FORMAT}"
    )


def history_bounds_query() -> str:
    branches = [
        f"SELECT '{table.name}' AS table, count() AS rows, "
        f"toUnixTimestamp(toDateTime(min({table.time_column}))) AS oldest_ts "
        f"FROM {facts.DATABASE}.{table.name} FINAL HAVING count() > 0"
        for table in BACKUP_TABLES
    ]
    return f"SELECT table, rows, oldest_ts FROM ({' UNION ALL '.join(branches)}) FORMAT JSONEachRow"


def protected_counts_query(cutoff: datetime) -> str:
    cutoff_sql = cutoff.astimezone(UTC).strftime(_CH_DATETIME)
    branches = [
        f"SELECT '{table.name}' AS table, count() AS rows "
        f"FROM {facts.DATABASE}.{table.name} FINAL "
        f"WHERE {table.time_column} < toDateTime64('{cutoff_sql}', {table.precision}, 'UTC')"
        for table in BACKUP_TABLES
    ]
    return f"SELECT table, rows FROM ({' UNION ALL '.join(branches)}) FORMAT JSONEachRow"


def _validate_non_negative_int(value: object, *, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise BackupError(f"{field} must be a non-negative integer")
    return value


def _parse_utc(value: object, *, field: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise BackupError(f"{field} must be an ISO-8601 UTC timestamp")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as exc:
        raise BackupError(f"{field} is not a valid ISO-8601 timestamp: {value!r}") from exc
    if parsed.tzinfo is None:
        raise BackupError(f"{field} must include a timezone offset or Z")
    return parsed.astimezone(UTC)


def _format_utc(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime(_ISO_UTC)


def _stage_tables(
    run: facts.SqlRunner,
    staging: Path,
    cutoff: datetime,
) -> list[dict[str, Any]]:
    table_entries: list[dict[str, Any]] = []
    for table in BACKUP_TABLES:
        output = run(export_query(table, cutoff))
        lines = [line for line in output.splitlines() if line.strip()]
        filename = f"{table.name}.jsonl"
        payload = "\n".join(lines) + ("\n" if lines else "")
        config_writers.atomic_write(staging / filename, payload, 0o600)
        table_entries.append({
            "file": filename,
            "name": table.name,
            "rows": len(lines),
            "time_column": table.time_column,
        })
    return table_entries


def _publish_staged(staging: Path, target: Path, filenames: Sequence[str]) -> None:
    previous = staging / ".previous"
    previous.mkdir()
    moved_prev: list[str] = []
    published: list[str] = []
    try:
        for name in filenames:
            dest = target / name
            if dest.exists():
                os.replace(dest, previous / name)
                moved_prev.append(name)
            os.replace(staging / name, dest)
            published.append(name)
    except Exception:
        for name in published:
            (target / name).unlink(missing_ok=True)
        for name in moved_prev:
            os.replace(previous / name, target / name)
        raise


def backup(
    run: facts.SqlRunner,
    target_dir: Path,
    *,
    older_than_days: int = DEFAULT_RETENTION_DAYS,
    now: datetime | None = None,
) -> dict[str, Any]:
    days = _validate_non_negative_int(older_than_days, field="older_than_days")
    moment = (now or datetime.now(UTC)).astimezone(UTC)
    cutoff = moment - timedelta(days=days)
    target = target_dir.expanduser().resolve(strict=False)
    target.mkdir(parents=True, exist_ok=True)

    staging = Path(tempfile.mkdtemp(dir=target, prefix=".backup-staging-"))
    try:
        table_entries = _stage_tables(run, staging, cutoff)
        created_iso = _format_utc(moment)
        cutoff_iso = _format_utc(cutoff)
        manifest: dict[str, Any] = {
            "backup_format": BACKUP_FORMAT,
            "created_at": created_iso,
            "cutoff_utc": cutoff_iso,
            "database": facts.DATABASE,
            "older_than_days": days,
            "schema_version": SCHEMA_VERSION,
            "tables": table_entries,
        }
        config_writers.atomic_write(
            staging / MANIFEST_NAME, json.dumps(manifest, indent=2, sort_keys=True) + "\n", 0o600
        )
        filenames = [*(str(entry["file"]) for entry in table_entries), MANIFEST_NAME]
        _publish_staged(staging, target, filenames)
    finally:
        shutil.rmtree(staging, ignore_errors=True)

    manifest_path = target / MANIFEST_NAME
    rows = {str(entry["name"]): int(entry["rows"]) for entry in table_entries}
    return {
        "backup_dir": str(target),
        "manifest": str(manifest_path),
        "schema_version": SCHEMA_VERSION,
        "created_at": created_iso,
        "cutoff_utc": cutoff_iso,
        "older_than_days": days,
        "rows": rows,
        "total_rows": sum(rows.values()),
    }


def _parse_table_entry(entry: object, seen: set[str]) -> _ManifestTable:
    if not isinstance(entry, dict):
        raise BackupError("manifest table entry must be a JSON object")
    name = entry.get("name")
    if not isinstance(name, str) or name not in _KNOWN_TABLES:
        raise BackupError(f"manifest lists unknown table: {name!r}")
    if name in seen:
        raise BackupError(f"manifest lists duplicate table: {name}")
    seen.add(name)
    filename = entry.get("file")
    if (
        not isinstance(filename, str)
        or not filename.strip()
        or Path(filename).name != filename
        or filename in {".", ".."}
    ):
        raise BackupError(f"manifest has invalid filename for {name}: {filename!r}")
    rows = _validate_non_negative_int(entry.get("rows"), field=f"tables[{name}].rows")
    return _ManifestTable(name=name, file=filename, rows=rows)


def _load_manifest(manifest_path: Path) -> _LoadedManifest:
    if not manifest_path.is_file():
        raise BackupError(f"backup manifest not found: {manifest_path}")
    try:
        document = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BackupError(f"backup manifest is unreadable: {manifest_path}: {exc}") from None
    if not isinstance(document, dict):
        raise BackupError("backup manifest must be a JSON object")
    version = document.get("schema_version")
    if version != SCHEMA_VERSION:
        raise BackupError(
            f"unsupported backup schema_version {version!r}; expected {SCHEMA_VERSION!r}"
        )
    created_at = _parse_utc(document.get("created_at"), field="created_at")
    cutoff_utc = _parse_utc(document.get("cutoff_utc"), field="cutoff_utc")
    raw_tables = document.get("tables")
    if not isinstance(raw_tables, list) or not raw_tables:
        raise BackupError("backup manifest must contain a non-empty tables list")
    seen: set[str] = set()
    tables = tuple(_parse_table_entry(item, seen) for item in raw_tables)
    return _LoadedManifest(
        schema_version=version,
        created_at=created_at,
        cutoff_utc=cutoff_utc,
        tables=tables,
    )


def _read_table_rows(source_dir: Path, entry: _ManifestTable) -> list[str]:
    data_path = source_dir / entry.file
    if not data_path.is_file():
        raise BackupError(f"backup data file missing for {entry.name}: {data_path}")
    try:
        text = data_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise BackupError(f"backup data file unreadable for {entry.name}: {exc}") from None
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for index, line in enumerate(lines, 1):
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError as exc:
            raise BackupError(f"{entry.file} line {index} is invalid JSON: {exc}") from None
        if not isinstance(parsed, dict):
            raise BackupError(f"{entry.file} line {index} must be a JSON object")
    if len(lines) != entry.rows:
        raise BackupError(
            f"{entry.file} has {len(lines)} row(s), but manifest expects {entry.rows}"
        )
    return lines


def _insert_batches(run: facts.SqlRunner, table: str, lines: Sequence[str]) -> None:
    for start in range(0, len(lines), INSERT_BATCH_SIZE):
        batch = "\n".join(lines[start : start + INSERT_BATCH_SIZE])
        run(f"INSERT INTO {facts.DATABASE}.{table} FORMAT {BACKUP_FORMAT}\n{batch}")


def restore(run: facts.SqlRunner, source_dir: Path) -> dict[str, Any]:
    source = source_dir.expanduser().resolve(strict=False)
    if not source.is_dir():
        raise BackupError(f"backup directory does not exist: {source}")
    manifest = _load_manifest(source / MANIFEST_NAME)
    payloads = [(entry, _read_table_rows(source, entry)) for entry in manifest.tables]
    restored: dict[str, int] = {}
    for entry, lines in payloads:
        if lines:
            _insert_batches(run, entry.name, lines)
        restored[entry.name] = len(lines)
    return {
        "source_dir": str(source),
        "schema_version": manifest.schema_version,
        "cutoff_utc": _format_utc(manifest.cutoff_utc),
        "rows": restored,
        "total_rows": sum(restored.values()),
    }


def _oldest_table_timestamps(run: facts.SqlRunner) -> dict[str, datetime]:
    output = run(history_bounds_query())
    oldest: dict[str, datetime] = {}
    for line in output.splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        table = str(row["table"])
        rows = int(row.get("rows", 0))
        epoch = int(row.get("oldest_ts", 0))
        if table in _KNOWN_TABLES and rows > 0 and epoch > 0:
            oldest[table] = datetime.fromtimestamp(epoch, UTC)
    return oldest


def _manifest_candidates(backup_dir: Path) -> list[Path]:
    if not backup_dir.is_dir():
        return []
    candidates: list[Path] = []
    direct = backup_dir / MANIFEST_NAME
    if direct.is_file():
        candidates.append(direct)
    for child in sorted(backup_dir.iterdir()):
        if child.name.startswith("."):
            continue
        nested = child / MANIFEST_NAME
        if child.is_dir() and nested.is_file():
            candidates.append(nested)
    return candidates


def _live_protected_counts(run: facts.SqlRunner, cutoff: datetime) -> dict[str, int]:
    output = run(protected_counts_query(cutoff))
    counts: dict[str, int] = {}
    for line in output.splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        table = str(row.get("table", ""))
        if table in _KNOWN_TABLES:
            counts[table] = int(row.get("rows", 0))
    return counts


def _incomplete_tables(
    manifest: _LoadedManifest, live_counts: Mapping[str, int]
) -> dict[str, dict[str, int]]:
    manifest_rows = {entry.name: entry.rows for entry in manifest.tables}
    return {
        table: {"live_rows": live_rows, "backup_rows": manifest_rows.get(table, 0)}
        for table, live_rows in sorted(live_counts.items())
        if live_rows > manifest_rows.get(table, 0)
    }


def _manifest_covers_retention(
    manifest: _LoadedManifest,
    *,
    retention_days: int,
    past_retention: Sequence[str],
    oldest_ts: datetime | None,
    live_counts: Mapping[str, int] | None = None,
) -> bool:
    if manifest.cutoff_utc < manifest.created_at - timedelta(days=retention_days):
        return False
    if not past_retention:
        return True
    manifest_tables = {entry.name for entry in manifest.tables}
    if not set(past_retention).issubset(manifest_tables):
        return False
    if oldest_ts is not None and manifest.cutoff_utc <= oldest_ts:
        return False
    return not (live_counts and _incomplete_tables(manifest, live_counts))


def _valid_manifests(backup_dir: Path) -> list[tuple[Path, _LoadedManifest]]:
    valid: list[tuple[Path, _LoadedManifest]] = []
    for candidate in _manifest_candidates(backup_dir):
        try:
            manifest = _load_manifest(candidate)
        except (BackupError, OSError):
            continue
        if not all((candidate.parent / entry.file).is_file() for entry in manifest.tables):
            continue
        valid.append((candidate, manifest))
    return valid


def _newest_manifest(
    manifests: Sequence[tuple[Path, _LoadedManifest]],
) -> tuple[Path, _LoadedManifest] | None:
    return max(manifests, key=lambda item: item[1].created_at, default=None)


@dataclass(frozen=True, slots=True)
class _RetentionScope:
    min_created_at: datetime
    retention_days: int
    retention_cutoff: datetime
    past_retention: tuple[str, ...]
    oldest_ts: datetime | None


def _select_backup_manifest(
    backup_dir: Path,
    scope: _RetentionScope,
    live_counts_for_cutoff: Callable[[datetime], dict[str, int]] | None = None,
) -> tuple[tuple[Path, _LoadedManifest] | None, bool, bool, dict[str, dict[str, int]]]:
    valid = _valid_manifests(backup_dir)
    counts_cache: dict[datetime, dict[str, int]] = {}

    def counts_for(cutoff: datetime) -> dict[str, int]:
        if live_counts_for_cutoff is None:
            return {}
        if cutoff not in counts_cache:
            counts_cache[cutoff] = live_counts_for_cutoff(cutoff)
        return counts_cache[cutoff]

    qualifying: list[tuple[Path, _LoadedManifest]] = []
    incomplete_by_manifest: dict[Path, dict[str, dict[str, int]]] = {}
    for candidate, manifest in valid:
        if manifest.created_at < scope.min_created_at:
            continue
        if not _manifest_covers_retention(
            manifest,
            retention_days=scope.retention_days,
            past_retention=scope.past_retention,
            oldest_ts=scope.oldest_ts,
        ):
            continue
        live_cutoff = max(manifest.cutoff_utc, scope.retention_cutoff)
        live_counts = counts_for(live_cutoff) if scope.past_retention else {}
        incomplete = _incomplete_tables(manifest, live_counts) if live_counts else {}
        if incomplete:
            incomplete_by_manifest[candidate] = incomplete
            continue
        qualifying.append((candidate, manifest))
    latest_qualifying = _newest_manifest(qualifying)
    latest = latest_qualifying if latest_qualifying is not None else _newest_manifest(valid)
    is_recent = latest is not None and latest[1].created_at >= scope.min_created_at
    incomplete = (
        {}
        if latest_qualifying is not None or latest is None
        else incomplete_by_manifest.get(latest[0], {})
    )
    return latest, latest_qualifying is not None, is_recent, incomplete


def backup_status(
    run: facts.SqlRunner,
    backup_dir: Path,
    *,
    retention_days: int = DEFAULT_RETENTION_DAYS,
    max_age_days: int = DEFAULT_MAX_AGE_DAYS,
    now: datetime | None = None,
) -> dict[str, Any]:
    retention = _validate_non_negative_int(retention_days, field="retention_days")
    max_age = _validate_non_negative_int(max_age_days, field="max_age_days")
    moment = (now or datetime.now(UTC)).astimezone(UTC)
    oldest_by_table = _oldest_table_timestamps(run)
    retention_cutoff = moment - timedelta(days=retention)
    past_retention = sorted(
        table for table, oldest in oldest_by_table.items() if oldest < retention_cutoff
    )
    oldest_ts = min(oldest_by_table.values(), default=None)
    resolved_dir = backup_dir.expanduser().resolve(strict=False)
    scope = _RetentionScope(
        min_created_at=moment - timedelta(days=max_age),
        retention_days=retention,
        retention_cutoff=retention_cutoff,
        past_retention=tuple(past_retention),
        oldest_ts=oldest_ts,
    )
    latest, has_qualifying, latest_is_recent, incomplete = _select_backup_manifest(
        resolved_dir,
        scope,
        live_counts_for_cutoff=(
            (lambda cutoff: _live_protected_counts(run, cutoff)) if past_retention else None
        ),
    )
    return {
        "needs_backup": bool(past_retention),
        "has_recent_backup": has_qualifying,
        "latest_backup_is_recent": latest_is_recent,
        "incomplete_tables": incomplete,
        "retention_days": retention,
        "max_age_days": max_age,
        "oldest_ts": _format_utc(oldest_ts) if oldest_ts is not None else None,
        "tables_past_retention": past_retention,
        "backup_dir": str(resolved_dir),
        "latest_backup_at": _format_utc(latest[1].created_at) if latest is not None else None,
        "latest_manifest": str(latest[0]) if latest is not None else None,
    }
