"""Public facade for Diagnosis v2 Stages 0-2 (scope_study, extract, theme_packets)."""

from __future__ import annotations

import datetime as dt
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from agent_introspection.diagnosis import theme_runner, themes
from agent_introspection.diagnosis.extract import extract
from agent_introspection.diagnosis.extract_sources import ExtractDeps, scope_study
from agent_introspection.facts import store as facts


def _expand_extract_paths(
    extract_json: Path | str | None,
    extract_jsons: Sequence[Path | str] | None,
) -> list[Path]:
    raw_entries: list[Path | str] = []
    if extract_json is not None:
        raw_entries.append(extract_json)
    if extract_jsons is not None:
        raw_entries.extend(extract_jsons)
    files: list[Path] = []
    seen: set[Path] = set()
    for entry in raw_entries:
        path = Path(entry).expanduser()
        if path.is_dir():
            candidates = sorted(p for p in path.glob("*.json") if p.is_file())
        elif path.is_file():
            candidates = [path]
        else:
            raise ValueError(f"extract JSON path does not exist: {entry}")
        for candidate in candidates:
            resolved = candidate.resolve()
            if resolved not in seen:
                seen.add(resolved)
                files.append(candidate)
    return files


def _load_extract_file(path: Path) -> dict[str, Any]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"failed to read extract JSON {path}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError(f"extract JSON {path} must contain a JSON object")
    return raw


def _load_extracts_by_bucket(
    extract_json: Path | str | None,
    extract_jsons: Sequence[Path | str] | None,
    extract_by_bucket: Mapping[str, Mapping[str, Any]] | None,
) -> tuple[dict[str, Mapping[str, Any]], dict[str, Any] | None]:
    indexed: dict[str, Mapping[str, Any]] = {}
    unkeyed: dict[str, Any] | None = None
    for path in _expand_extract_paths(extract_json, extract_jsons):
        payload = _load_extract_file(path)
        bucket_name = str(payload.get("project_bucket") or "").strip()
        if bucket_name:
            indexed[bucket_name] = payload
        else:
            unkeyed = payload
    if isinstance(extract_by_bucket, Mapping):
        for key, raw_payload in extract_by_bucket.items():
            if isinstance(raw_payload, Mapping):
                bucket_name = str(key or raw_payload.get("project_bucket") or "").strip()
                if bucket_name:
                    indexed[bucket_name] = raw_payload
    return indexed, unkeyed


def theme_packets(  # ruff: ignore[too-many-parameters]
    run: facts.SqlRunner,
    *,
    bucket: str = "",
    bucket_class: str = "",
    include_unattributed: bool = False,
    theme_ids: Sequence[str] = (),
    days: int = 90,
    recent_days: int = 14,
    prior_days: int = 42,
    window_mode: str = "calendar",
    harness: str = "",
    since: str | None = None,
    until: str | None = None,
    hygiene: str = "",
    extract_data: Mapping[str, Any] | None = None,
    extract_by_bucket: Mapping[str, Mapping[str, Any]] | None = None,
    extract_json: Path | str | None = None,
    extract_jsons: Sequence[Path | str] | None = None,
    jev_runner: themes.JevSliceRunner | None = None,
    extra_caveats: Sequence[dict[str, str]] = (),
    database: str = facts.DATABASE,
    as_of: dt.date | str | None = None,
    portfolio: bool = False,
    safety_families: Sequence[str] = (),
    exclude_pii: bool = False,
    safety_tier: str = "all",
) -> dict[str, Any]:
    """Stage 2 deterministic TH-01..TH-12 theme packets with AE-19 trend gating."""
    indexed, unkeyed = _load_extracts_by_bucket(extract_json, extract_jsons, extract_by_bucket)
    effective_extract_data = extract_data if extract_data is not None else unkeyed
    return theme_runner.theme_packets(
        run,
        bucket=bucket,
        bucket_class=bucket_class,
        include_unattributed=include_unattributed,
        theme_ids=theme_ids,
        days=days,
        recent_days=recent_days,
        prior_days=prior_days,
        window_mode=window_mode,
        harness=harness,
        since=since,
        until=until,
        hygiene=hygiene,
        extract_data=effective_extract_data,
        extract_by_bucket=indexed or None,
        jev_runner=jev_runner,
        extra_caveats=extra_caveats,
        database=database,
        as_of=as_of,
        portfolio=portfolio,
        safety_families=safety_families,
        exclude_pii=exclude_pii,
        safety_tier=safety_tier,
    )


__all__ = [
    "ExtractDeps",
    "extract",
    "scope_study",
    "theme_packets",
]
