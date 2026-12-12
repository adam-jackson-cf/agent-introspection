"""Stage 1 extract path normalization, AE-16 fault linkage, and external bridge scoping."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from agent_introspection.diagnosis import _sql, ast_metrics, bridges, fault_linkage

_HOME_PREFIX_RE = re.compile(r"^(?:/private)?/(?:Users|home)/[^/]+(?=/|$)|^/root(?=/|$)")
_DRIVE_PATH_RE = re.compile(r"^[A-Za-z]:/")
_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass(frozen=True)
class ExtractBridgeConfig:
    project_bucket: str
    since: str | None
    until: str | None
    agent_rails_logs: tuple[Path, ...]
    jev_audit_dir: Path | None
    session_jsonls: tuple[Path, ...]
    session_harness: str
    include_gh: bool
    gh_repo: str | None
    gh_runner: bridges.CommandRunner | None


def validate_iso_timestamp(value: str, *, field_name: str = "until") -> float:
    """Strictly parse an ISO-8601 timestamp string into UTC epoch seconds."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty ISO-8601 timestamp")
    try:
        return fault_linkage.parse_timestamp_utc(value)
    except ValueError as exc:
        raise ValueError(f"{field_name} must be a valid ISO-8601 timestamp: {value!r}") from exc


def canonicalize_iso_bound(
    value: str,
    *,
    end_of_day: bool = False,
    field_name: str = "timestamp",
) -> str:
    """Validate and canonicalize an ISO-8601 date or timestamp into UTC ``YYYY-MM-DDTHH:MM:SSZ``."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a non-empty ISO-8601 timestamp")
    text = value.strip()
    if _DATE_ONLY_RE.fullmatch(text):
        try:
            date.fromisoformat(text)
        except ValueError as exc:
            raise ValueError(f"{field_name} must be a valid ISO-8601 timestamp: {value!r}") from exc
        suffix = "T23:59:59Z" if end_of_day else "T00:00:00Z"
        return f"{text}{suffix}"
    epoch = validate_iso_timestamp(text, field_name=field_name)
    return fault_linkage.format_timestamp_utc(epoch)


def resolve_time_bounds(
    since: str | None,
    until: str | None,
) -> tuple[str | None, str | None]:
    """Parse and validate optional ``since`` / ``until`` once into canonical UTC ISO-8601."""
    canon_since = (
        canonicalize_iso_bound(since, end_of_day=False, field_name="since")
        if since is not None
        else None
    )
    canon_until = (
        canonicalize_iso_bound(until, end_of_day=True, field_name="until")
        if until is not None
        else None
    )
    if (
        canon_since is not None
        and canon_until is not None
        and fault_linkage.parse_timestamp_utc(canon_since)
        > fault_linkage.parse_timestamp_utc(canon_until)
    ):
        raise ValueError(
            f"since ({canon_since}) must be less than or equal to until ({canon_until})"
        )
    return canon_since, canon_until


def resolve_observation_cutoff(
    until: str | None,
    *,
    now_epoch: float | None = None,
) -> str:
    """Resolve canonical UTC ISO observation cutoff from explicit ``until`` or current time."""
    if until is not None:
        return canonicalize_iso_bound(until, end_of_day=True, field_name="until")
    epoch = now_epoch if now_epoch is not None else datetime.now(UTC).timestamp()
    return fault_linkage.format_timestamp_utc(epoch)


def _collapse_posix_segments(path: str, *, allow_root_clamp: bool) -> str | None:
    stack: list[str] = []
    for part in path.split("/"):
        if not part or part == ".":
            continue
        if part == "..":
            if stack:
                stack.pop()
            elif not allow_root_clamp:
                return None
            continue
        stack.append(part)
    return "/".join(stack)


def _read_git_pointer(path: Path, base: Path, prefix: str = "") -> Path | None:
    if not path.is_file():
        return None
    text = path.read_text(encoding="utf-8", errors="replace").strip()
    if not text.startswith(prefix):
        return None
    target = text.removeprefix(prefix).strip()
    return (base / target).resolve() if target else None


def _git_common_dir(repo: Path) -> Path | None:
    dot_git = repo / ".git"
    if dot_git.is_dir():
        return dot_git
    gitdir = _read_git_pointer(dot_git, repo, "gitdir:")
    if gitdir is None:
        return None
    return _read_git_pointer(gitdir / "commondir", gitdir) or gitdir


def _git_worktree_roots(repo: Path) -> tuple[Path, ...]:
    common = _git_common_dir(repo)
    if common is None:
        return ()
    roots = [common.parent] if common.name == ".git" else []
    worktrees_dir = common / "worktrees"
    if worktrees_dir.is_dir():
        for entry in sorted(worktrees_dir.iterdir()):
            linked_git = _read_git_pointer(entry / "gitdir", entry)
            if linked_git is not None:
                roots.append(linked_git.parent)
    return tuple(roots)


def repo_path_prefixes(
    resolved_repo: Path,
    raw_repo: Path,
    *,
    home_dir: Path | None = None,
) -> tuple[str, ...]:
    candidates: list[str] = []
    for base in (resolved_repo, raw_repo, *_git_worktree_roots(resolved_repo)):
        posix = base.as_posix().rstrip("/")
        if not posix:
            continue
        candidates.append(posix)
        if posix.startswith(("/private/var/", "/private/tmp/")):
            candidates.append(posix.removeprefix("/private"))
    resolved_home = (home_dir if home_dir is not None else Path.home()).resolve()
    home_posix = resolved_home.as_posix().rstrip("/")
    for posix in list(candidates):
        if home_posix and posix.startswith(f"{home_posix}/"):
            candidates.append("~/" + posix[len(home_posix) + 1 :])
        shortened = _HOME_PREFIX_RE.sub("~", posix, count=1)
        if shortened.startswith("~/"):
            candidates.append(shortened)
    return tuple(sorted(dict.fromkeys(candidates), key=len, reverse=True))


def _match_prefixed_path(norm: str, prefixes: tuple[str, ...]) -> str | None:
    for prefix in prefixes:
        if norm.startswith(f"{prefix}/"):
            return norm[len(prefix) + 1 :]
    return None


def _to_repo_relative_path(raw: str, prefixes: tuple[str, ...]) -> str | None:
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned or cleaned == "~" or _DRIVE_PATH_RE.match(cleaned):
        return None
    if cleaned.startswith("~"):
        if not cleaned.startswith("~/"):
            return None
        collapsed = _collapse_posix_segments(cleaned[2:], allow_root_clamp=False)
        return _match_prefixed_path(f"~/{collapsed}", prefixes) if collapsed else None
    if cleaned.startswith("/"):
        collapsed = _collapse_posix_segments(cleaned, allow_root_clamp=True)
        return _match_prefixed_path(f"/{collapsed}", prefixes) if collapsed else None
    return _collapse_posix_segments(cleaned, allow_root_clamp=False) or None


def normalize_extract_telemetry(
    session_windows: Sequence[Mapping[str, Any]],
    telemetry_events: Sequence[Mapping[str, Any]],
    prefixes: tuple[str, ...],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    norm_windows: list[dict[str, Any]] = []
    for row in session_windows:
        raw_files = row.get("edited_files", ())
        seq = (
            raw_files if isinstance(raw_files, Sequence) and not isinstance(raw_files, str) else ()
        )
        files = [
            rel
            for item in seq
            if item and (rel := _to_repo_relative_path(str(item), prefixes)) is not None
        ]
        if files:
            norm_windows.append({**dict(row), "edited_files": list(dict.fromkeys(files))})
    norm_events: list[dict[str, Any]] = []
    for event in telemetry_events:
        rel = _to_repo_relative_path(str(event.get("file_path", "")), prefixes)
        if rel is not None:
            norm_events.append({**dict(event), "file_path": rel})
    return norm_windows, norm_events


def _task_provenance(
    tasks: Sequence[tuple[float, Mapping[str, Any]]], commit_epoch: float
) -> dict[str, Any]:
    started = [(start, task) for start, task in tasks if start <= commit_epoch]
    _, task = max(started, key=lambda item: item[0]) if started else tasks[0]
    return {
        "harness": str(task.get("harness") or ""),
        "model": str(task.get("model") or ""),
        "effort": str(task.get("effort") or ""),
        "post_compaction": any(_sql.as_int(t.get("compactions")) > 0 for _, t in started),
    }


def attach_task_provenance(
    symbol_deltas: Sequence[Mapping[str, Any]],
    task_rows: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    by_session: dict[str, list[tuple[float, Mapping[str, Any]]]] = defaultdict(list)
    for row in task_rows:
        session_id = str(row.get("session_id") or "")
        try:
            start = fault_linkage.parse_timestamp_utc(str(row.get("start_ts") or ""))
        except ValueError:
            continue
        if session_id:
            by_session[session_id].append((start, row))
    for session_tasks in by_session.values():
        session_tasks.sort(key=lambda item: item[0])
    out: list[dict[str, Any]] = []
    for delta in symbol_deltas:
        tasks = by_session.get(str(delta.get("session_id") or ""))
        if not tasks:
            out.append(dict(delta))
            continue
        try:
            commit_epoch = fault_linkage.parse_timestamp_utc(str(delta.get("commit_ts") or ""))
        except ValueError:
            out.append(dict(delta))
            continue
        out.append({**delta, **_task_provenance(tasks, commit_epoch)})
    return out


def _is_measured_test_delta(delta: Mapping[str, Any]) -> bool:
    change_type = delta.get("change_type")
    if change_type is None:
        return True
    before_missing = change_type != "created" and delta.get("before") is None
    after_missing = change_type != "deleted" and delta.get("after") is None
    return not (before_missing or after_missing)


def split_measured_test_deltas(
    test_deltas: Sequence[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    measured: list[dict[str, Any]] = []
    unmeasured: list[dict[str, Any]] = []
    for delta in test_deltas:
        (measured if _is_measured_test_delta(delta) else unmeasured).append(dict(delta))
    return measured, unmeasured


def _to_entity_changes(symbol_deltas: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    entities: list[dict[str, Any]] = []
    for delta in symbol_deltas:
        sloc_delta = _sql.as_int(delta.get("delta_sloc", delta.get("sloc_delta")))
        cog_delta = _sql.as_int(delta.get("delta_cognitive", delta.get("cognitive_delta")))
        entities.append({
            "project_bucket": str(delta.get("project_bucket", "")),
            "commit_sha": str(delta.get("commit_sha", "")),
            "commit_ts": str(delta.get("commit_ts", "")),
            "file_path": str(delta.get("file_path", "")),
            "qualified_name": str(delta.get("qualified_name", "")),
            "is_test_file": bool(delta.get("is_test_file", False)),
            "change_type": str(delta.get("change_type", "modified")),
            "cognitive_delta": cog_delta,
            "sloc_delta": sloc_delta,
            "session_id": str(delta.get("session_id") or ""),
            "harness": str(delta.get("harness") or ""),
            "model": str(delta.get("model") or ""),
            "effort": str(delta.get("effort") or ""),
            "post_compaction": bool(delta.get("post_compaction", False)),
            "commit_author_mode": str(delta.get("commit_author_mode") or "unmatched_commit"),
        })
    return entities


def _to_followup_commits(commits: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    followups: list[dict[str, Any]] = []
    for commit in commits:
        touched = [str(p) for p in commit.get("touched_files", ()) if p]
        test_files = [p for p in touched if ast_metrics.is_test_file(p)]
        raw_file_churn = commit.get("file_churn")
        file_churn: Mapping[str, Any] | None = (
            raw_file_churn if isinstance(raw_file_churn, Mapping) else None
        )
        fallback_churn = (
            _sql.as_int(commit.get("lines_added")) + _sql.as_int(commit.get("lines_removed"))
            if len(touched) == 1
            else 0
        )
        for file_path in touched:
            churn = (
                _sql.as_int(file_churn.get(file_path, 0))
                if file_churn is not None
                else fallback_churn
            )
            followups.append({
                "project_bucket": str(commit.get("project_bucket", "")),
                "commit_sha": str(commit.get("commit_sha", "")),
                "commit_ts": str(commit.get("commit_ts", "")),
                "file_path": file_path,
                "commit_kind": str(commit.get("commit_kind", "regular")),
                "is_revert": bool(commit.get("is_revert", False)),
                "is_fixup": bool(commit.get("is_fixup", False)),
                "churn_lines": churn,
                "session_id": str(commit.get("session_id") or ""),
                "touched_test_files": test_files,
            })
    return followups


def build_fault_linkage(
    git_data: Mapping[str, Any],
    telemetry_events: Sequence[Mapping[str, Any]],
    *,
    observation_cutoff: str,
    telemetry_coverage_start: str | None,
    telemetry_coverage_end: str | None = None,
) -> dict[str, Any]:
    """Run AE-16 forward fault linkage and cutoff-aware summary."""
    linkage_records = fault_linkage.link_faults(
        _to_entity_changes(git_data["symbol_deltas"]),
        telemetry_events=telemetry_events,
        followup_commits=_to_followup_commits(git_data["commits"]),
    )
    telemetry_available = (
        telemetry_coverage_start is not None and telemetry_coverage_end is not None
    )
    start_epoch = (
        fault_linkage.parse_timestamp_utc(telemetry_coverage_start)
        if telemetry_available and telemetry_coverage_start is not None
        else None
    )
    end_epoch = (
        fault_linkage.parse_timestamp_utc(telemetry_coverage_end)
        if telemetry_available and telemetry_coverage_end is not None
        else None
    )
    covered_flags = [
        start_epoch is not None
        and end_epoch is not None
        and start_epoch <= fault_linkage.parse_timestamp_utc(rec.commit_ts) <= end_epoch
        for rec in linkage_records
    ]
    measured = [
        rec
        for rec, covered in zip(linkage_records, covered_flags, strict=True)
        if covered or not telemetry_available
    ]
    uncovered = [
        rec
        for rec, covered in zip(linkage_records, covered_flags, strict=True)
        if telemetry_available and not covered
    ]
    cutoff_epoch = fault_linkage.parse_timestamp_utc(observation_cutoff)
    measured_cutoff = (
        fault_linkage.format_timestamp_utc(min(cutoff_epoch, end_epoch))
        if end_epoch is not None
        else observation_cutoff
    )
    linkage_summary = {
        **fault_linkage.summarize_fault_linkage(
            measured,
            observation_cutoff=measured_cutoff,
            telemetry_measured=telemetry_available,
        ),
        "fault_evidence": "telemetry_and_git" if telemetry_available else "git_only",
        "telemetry_uncovered_entities": len(uncovered),
        "telemetry_uncovered": fault_linkage.summarize_fault_linkage(
            uncovered,
            observation_cutoff=observation_cutoff,
            telemetry_measured=False,
        ),
    }
    return {
        "observation_cutoff": observation_cutoff,
        "telemetry_coverage_start": telemetry_coverage_start if telemetry_available else None,
        "telemetry_coverage_end": telemetry_coverage_end if telemetry_available else None,
        "summary": linkage_summary,
        "records": [
            {**rec.to_dict(), "telemetry_covered": covered}
            for rec, covered in zip(linkage_records, covered_flags, strict=True)
        ],
    }


def _scope_agent_rails_bridge(
    rails: Mapping[str, Any],
    project_bucket: str,
) -> dict[str, Any]:
    events = [
        dict(ev)
        for ev in rails.get("events", ())
        if isinstance(ev, Mapping) and str(ev.get("project_bucket") or "") == project_bucket
    ]
    by_decision: dict[str, int] = defaultdict(int)
    by_rule_id: dict[str, int] = defaultdict(int)
    by_hook_event: dict[str, int] = defaultdict(int)
    for ev in events:
        by_decision[str(ev.get("decision") or "unknown")] += 1
        if ev.get("rule_id"):
            by_rule_id[str(ev["rule_id"])] += 1
        if ev.get("hook_event"):
            by_hook_event[str(ev["hook_event"])] += 1
    return {
        **dict(rails),
        "project_bucket": project_bucket,
        "event_count": len(events),
        "events": events,
        "summary": {
            "by_decision": dict(sorted(by_decision.items())),
            "by_rule_id": dict(sorted(by_rule_id.items())),
            "by_hook_event": dict(sorted(by_hook_event.items())),
        },
    }


def _scope_jev_guard_bridge(jev: Mapping[str, Any]) -> dict[str, Any]:
    events = [
        {**dict(ev), "project_bucket": str(ev.get("project_bucket") or "unattributed")}
        for ev in jev.get("events", ())
        if isinstance(ev, Mapping)
    ]
    return {
        **dict(jev),
        "project_bucket": "unattributed",
        "event_count": len(events),
        "events": events,
    }


def run_extract_bridges(cfg: ExtractBridgeConfig) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if cfg.agent_rails_logs:
        raw_rails = bridges.read_agent_rails_events(
            cfg.agent_rails_logs, since=cfg.since, until=cfg.until
        )
        out["agent_rails"] = _scope_agent_rails_bridge(raw_rails, cfg.project_bucket)
    if cfg.jev_audit_dir is not None:
        raw_jev = bridges.read_jev_guard_audit(cfg.jev_audit_dir, since=cfg.since, until=cfg.until)
        out["jev_guard"] = _scope_jev_guard_bridge(raw_jev)
    if cfg.session_jsonls:
        out["session_jsonl"] = bridges.read_session_jsonl_metadata(
            cfg.session_jsonls, harness=cfg.session_harness, since=cfg.since, until=cfg.until
        )
    if cfg.include_gh:
        if cfg.gh_repo:
            out["gh_pr"] = bridges.fetch_gh_pr_metadata(
                cfg.gh_repo, since=cfg.since, until=cfg.until, runner=cfg.gh_runner
            )
        else:
            out["gh_pr"] = {
                "bridge": "gh_pr",
                "anchor": "AE-11",
                "status": "missing_gh_repo",
                "pr_count": 0,
                "prs": [],
            }
    return out
