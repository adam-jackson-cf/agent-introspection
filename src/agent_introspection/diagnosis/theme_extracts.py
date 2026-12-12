"""Pure in-memory extract JSON normalizers for Stage 2 theme packets."""

from __future__ import annotations

import datetime as dt
import math
from collections.abc import Mapping, Sequence
from pathlib import PurePosixPath
from typing import Any

from agent_introspection.diagnosis import _sql, jev_actions, themes

_MAX_JEV_CANDIDATES = jev_actions.DEFAULT_MAX_SLICE_ITEMS
_BLOCKED_DECISIONS = frozenset({"block", "blocked", "deny", "denied", "reject", "rejected"})
_NOOP_DECISIONS = frozenset({"allow", "allowed", "pass", "passed", "ok", "noop", "unknown", ""})
_CANCELLED_DECISIONS = frozenset({"cancel", "cancelled", "canceled"})


def _is_after_observation_date(raw_ts: Any, observation_date: dt.date | None) -> bool:
    if observation_date is None or not isinstance(raw_ts, str) or not (text := raw_ts.strip()):
        return False
    if (epoch := themes.parse_iso_utc(text)) is not None:
        return dt.datetime.fromtimestamp(epoch, dt.UTC).date() > observation_date
    try:
        return len(text) >= 10 and dt.date.fromisoformat(text[:10]) > observation_date
    except ValueError:
        return False


def _item_ts(item: Mapping[str, Any]) -> Any:
    for key in ("commit_ts", "ts", "occurred_at", "timestamp", "date"):
        if val := item.get(key):
            return val
    return None


def _record_future_sha(entry: Any, observation_date: dt.date, out: set[str]) -> None:
    if (
        isinstance(entry, Mapping)
        and _is_after_observation_date(_item_ts(entry), observation_date)
        and (sha := str(entry.get("commit_sha") or "").strip())
    ):
        out.add(sha)
        out.add(sha[:12])


def _future_commit_shas(
    extract_data: Mapping[str, Any], observation_date: dt.date | None
) -> set[str]:
    if observation_date is None:
        return set()
    future: set[str] = set()
    blocks: tuple[tuple[str, tuple[str, ...]], ...] = (
        ("git", ("commits", "test_deltas", "symbol_deltas")),
        ("ae18", ("changepoints", "baseline_history")),
    )
    for section, keys in blocks:
        block = extract_data.get(section)
        if not isinstance(block, Mapping):
            continue
        for key in keys:
            entries = block.get(key)
            if isinstance(entries, Sequence) and not isinstance(entries, str | bytes):
                for entry in entries:
                    _record_future_sha(entry, observation_date, future)
        if section == "ae18":
            _record_future_sha(block.get("latest_baseline"), observation_date, future)
    return future


def _resolve_ae18_baseline_snapshot(
    ae18: Mapping[str, Any], observation_date: dt.date | None
) -> Mapping[str, Any] | None:
    latest = ae18.get("latest_baseline")
    if observation_date is None:
        return latest if isinstance(latest, Mapping) else None
    if isinstance(latest, Mapping) and not _is_after_observation_date(
        latest.get("commit_ts"), observation_date
    ):
        return latest
    raw_history = ae18.get("baseline_history")
    if not isinstance(raw_history, Sequence) or isinstance(raw_history, str | bytes):
        return None
    valid = [
        snap
        for snap in raw_history
        if isinstance(snap, Mapping)
        and not _is_after_observation_date(snap.get("commit_ts"), observation_date)
    ]
    if not valid:
        return None
    if any(_commit_epoch(snap) != -math.inf for snap in valid):
        return max(valid, key=_commit_epoch)
    return valid[-1]


def _ae18_baseline_for_themes(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> dict[str, Any]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return {}
    latest = _resolve_ae18_baseline_snapshot(ae18, observation_date)
    if latest is None:
        return {}
    raw_gates = latest.get("gates")
    gates: Mapping[str, Any] = raw_gates if isinstance(raw_gates, Mapping) else {}
    raw_gov = latest.get("governance_files")
    gov: Mapping[str, Any] = raw_gov if isinstance(raw_gov, Mapping) else {}
    gov_paths = [str(path) for path in gov]
    has_agents_md = any(PurePosixPath(p).name == "AGENTS.md" for p in gov_paths)
    has_claude_md = any(PurePosixPath(p).name == "CLAUDE.md" for p in gov_paths)
    skills_count = sum(
        1
        for p in gov_paths
        if PurePosixPath(p).name == "SKILL.md"
        or p.startswith((".agents/skills/", ".claude/skills/"))
    )
    return {
        "has_agents_md": has_agents_md or bool(gates.get("agents_md")),
        "has_claude_md": has_claude_md,
        "skills_count": skills_count,
        "total_instruction_bytes": _sql.as_int(latest.get("total_governance_bytes")),
        "pre_commit_present": bool(gates.get("pre_commit")),
        "ci_present": bool(gates.get("ci")),
    }


def _regime_markers_from_extract(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return []
    raw_cps = ae18.get("changepoints", ())
    if not isinstance(raw_cps, Sequence):
        return []
    markers: list[dict[str, Any]] = []
    for cp in raw_cps:
        if not isinstance(cp, Mapping):
            continue
        if _is_after_observation_date(cp.get("commit_ts"), observation_date):
            continue
        date = str(cp.get("commit_ts", ""))[:10]
        if len(date) != 10:
            continue
        cats = cp.get("categories", ())
        kind = ",".join(str(c) for c in cats) if isinstance(cats, Sequence) else "governance"
        markers.append({
            "date": date,
            "kind": kind or "governance",
            "label": themes.sanitize_text(str(cp.get("subject", "")))[:80],
            "commit_sha": str(cp.get("commit_sha", ""))[:12],
        })
    return markers


def _commit_epoch(delta: Mapping[str, Any]) -> float:
    epoch = themes.parse_iso_utc(delta.get("commit_ts"))
    return -math.inf if epoch is None else epoch


def _current_test_deltas(
    test_deltas: Any, observation_date: dt.date | None = None
) -> list[Mapping[str, Any]]:
    latest: dict[str, tuple[float, Mapping[str, Any]]] = {}
    for td in test_deltas:
        if not isinstance(td, Mapping):
            continue
        if _is_after_observation_date(td.get("commit_ts"), observation_date):
            continue
        path = str(td.get("file_path", ""))
        epoch = _commit_epoch(td)
        current = latest.get(path)
        if current is None or epoch > current[0]:
            latest[path] = (epoch, td)
    return [td for _, td in latest.values() if isinstance(td.get("after"), Mapping)]


def _comment_only_snapshots(
    commits: Any,
    attached_shas: set[str],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    if not isinstance(commits, Sequence) or isinstance(commits, str | bytes):
        return []
    out: list[dict[str, Any]] = []
    seen_shas = set(attached_shas)
    for commit in commits:
        if not isinstance(commit, Mapping):
            continue
        if _is_after_observation_date(commit.get("commit_ts"), observation_date):
            continue
        comments = commit.get("comments_added")
        if not isinstance(comments, Mapping):
            continue
        sha = str(commit.get("commit_sha", ""))
        if sha and sha in seen_shas:
            continue
        if sha:
            seen_shas.add(sha)
        if any(_sql.as_int(v) > 0 for v in comments.values()):
            out.append({
                "is_test_file": False,
                "comment_only": True,
                "comment_subtypes": dict(comments),
            })
    return out


def _ast_snapshots_from_extract(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    future_shas = _future_commit_shas(extract_data, observation_date)
    snapshots: list[dict[str, Any]] = []
    for td in _current_test_deltas(git_block.get("test_deltas", ()), observation_date):
        after = td["after"]
        test_entry: dict[str, Any] = {
            "is_test_file": True,
            "file_path": str(td.get("file_path", "")),
            "language": str(td.get("language", "unknown")),
            "assertion_count": _sql.as_int(after.get("assertion_count")),
            "mock_to_assertion_ratio": _sql.as_opt_float(after.get("mock_to_assertion_ratio")),
            "control_flow_count": _sql.as_int(after.get("in_test_control_flow")),
            "sleep_wait_markers": _sql.as_int(after.get("sleep_wait_markers")),
        }
        if after.get("zero_assertion_tests") is not None:
            test_entry["zero_assertion_tests"] = _sql.as_int(after.get("zero_assertion_tests"))
        if after.get("test_count") is not None:
            test_entry["test_count"] = _sql.as_int(after.get("test_count"))
        snapshots.append(test_entry)
    comments_by_sha = {
        str(c.get("commit_sha", "")): c.get("comments_added")
        for c in git_block.get("commits", ())
        if isinstance(c, Mapping)
        and isinstance(c.get("comments_added"), Mapping)
        and not _is_after_observation_date(c.get("commit_ts"), observation_date)
    }
    attached_comments: set[str] = set()
    for sd in git_block.get("symbol_deltas", ()):
        if not isinstance(sd, Mapping) or bool(sd.get("is_test_file")):
            continue
        sha = str(sd.get("commit_sha", ""))
        if _is_after_observation_date(sd.get("commit_ts"), observation_date) or (
            sha and sha in future_shas
        ):
            continue
        entry: dict[str, Any] = {
            "is_test_file": False,
            "file_path": str(sd.get("file_path", "")),
            "language": str(sd.get("language", "unknown")),
            "change_type": str(sd.get("change_type", "modified")),
            "sloc_after": sd.get("after_sloc", sd.get("sloc_after")),
            "cognitive_after": sd.get("after_cognitive", sd.get("cognitive_after")),
            "sloc_delta": _sql.as_int(sd.get("delta_sloc", sd.get("sloc_delta"))),
            "cognitive_delta": _sql.as_int(sd.get("delta_cognitive", sd.get("cognitive_delta"))),
        }
        if sha and sha in comments_by_sha and sha not in attached_comments:
            entry["comment_subtypes"] = comments_by_sha[sha]
            attached_comments.add(sha)
        snapshots.append(entry)
    snapshots.extend(
        _comment_only_snapshots(git_block.get("commits", ()), attached_comments, observation_date)
    )
    return snapshots


def _window_has_fault(window: Any) -> bool:
    if not isinstance(window, Mapping):
        return False
    return (
        _sql.as_int(window.get("tool_failures"))
        + _sql.as_int(window.get("user_corrections"))
        + _sql.as_int(window.get("verify_failures"))
        + _sql.as_int(window.get("build_errors"))
        + _sql.as_int(window.get("reverts_or_fixups"))
    ) > 0


def _fault_linkages_from_extract(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> tuple[list[dict[str, Any]], str | None]:
    block = extract_data.get("fault_linkage")
    if not isinstance(block, Mapping):
        return [], None
    raw_cutoff = block.get("observation_cutoff")
    if not (isinstance(raw_cutoff, str) and raw_cutoff.strip()):
        raw_window = extract_data.get("window")
        if isinstance(raw_window, Mapping):
            raw_cutoff = raw_window.get("until")
    cutoff = raw_cutoff.strip() if isinstance(raw_cutoff, str) and raw_cutoff.strip() else None
    coverage_end = block.get("telemetry_coverage_end")
    end_epoch = themes.parse_iso_utc(coverage_end)
    cutoff_epoch = themes.parse_iso_utc(cutoff)
    if end_epoch is not None and (cutoff_epoch is None or end_epoch < cutoff_epoch):
        cutoff = str(coverage_end).strip()
        cutoff_epoch = end_epoch
    if observation_date is not None and cutoff is not None:
        obs_cutoff = f"{observation_date.isoformat()}T23:59:59Z"
        obs_epoch = themes.parse_iso_utc(obs_cutoff)
        if obs_epoch is not None and (cutoff_epoch is None or cutoff_epoch > obs_epoch):
            cutoff = obs_cutoff
    out: list[dict[str, Any]] = []
    for rec in block.get("records", ()):
        if not isinstance(rec, Mapping):
            continue
        if _is_after_observation_date(rec.get("commit_ts"), observation_date):
            continue
        raw_windows = rec.get("windows")
        windows: Mapping[str, Any] = raw_windows if isinstance(raw_windows, Mapping) else {}
        out.append({
            "commit_sha": str(rec.get("commit_sha", "")),
            "commit_ts": str(rec.get("commit_ts", "")),
            "file_path": str(rec.get("file_path", "")),
            "qualified_name": str(rec.get("qualified_name", "")),
            "fault_7d": _window_has_fault(windows.get("7d")),
            "fault_30d": _window_has_fault(windows.get("30d")),
            "monotonic_complexity_ratchet": _sql.as_int(rec.get("complexity_ratchet_streak")) > 0,
            "telemetry_covered": rec.get("telemetry_covered") is not False,
        })
    return out, cutoff


def _event_matches_bucket(ev: Mapping[str, Any], target_bucket: str, extract_bucket: str) -> bool:
    ev_bucket = str(ev.get("project_bucket") or "").strip()
    return ev_bucket == target_bucket if ev_bucket else target_bucket == extract_bucket


def _extract_bridge_buckets(extract_data: Mapping[str, Any] | None) -> set[str]:
    block = extract_data.get("bridges") if isinstance(extract_data, Mapping) else None
    if not isinstance(block, Mapping):
        return set()
    return {
        ev_bucket
        for key in ("agent_rails", "jev_guard")
        if isinstance(bridge := block.get(key), Mapping)
        for ev in bridge.get("events", ())
        if isinstance(ev, Mapping) and (ev_bucket := str(ev.get("project_bucket") or "").strip())
    }


def _hook_events_from_extract(
    extract_data: Mapping[str, Any],
    target_bucket: str,
    extract_bucket: str,
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    block = extract_data.get("bridges")
    if not isinstance(block, Mapping):
        return []
    events: list[dict[str, Any]] = []
    for bridge_name, is_rails in (("agent_rails", True), ("jev_guard", False)):
        bridge = block.get(bridge_name)
        if not isinstance(bridge, Mapping):
            continue
        for ev in bridge.get("events", ()):
            if (
                not isinstance(ev, Mapping)
                or not _event_matches_bucket(ev, target_bucket, extract_bucket)
                or _is_after_observation_date(_item_ts(ev), observation_date)
            ):
                continue
            dec = str(ev.get("decision", "")).lower()
            src = (
                str(ev.get("rule_id") or ev.get("hook_event") or "unknown")
                if is_rails
                else str(ev.get("policy") or "unknown")
            )
            events.append({
                "source": f"{bridge_name}:{src}",
                "blocked": dec in _BLOCKED_DECISIONS,
                "triggered": dec not in _NOOP_DECISIONS,
                "cancelled": dec in _CANCELLED_DECISIONS if is_rails else False,
                "latency_ms": _sql.as_opt_float(ev.get("latency_ms")),
            })
    return events


def _derive_weakened_test_candidates(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    weakened: list[dict[str, Any]] = []
    for td in git_block.get("test_deltas", ()):
        if not isinstance(td, Mapping):
            continue
        if _is_after_observation_date(td.get("commit_ts"), observation_date):
            continue
        if (
            _sql.as_int(td.get("delta_assertion_count")) < 0
            or _sql.as_int(td.get("delta_skip_xfail_count")) > 0
        ):
            weakened.append({
                "item_id": f"{td.get('commit_sha', '')}:{td.get('file_path', '')}",
                "diff_summary": themes.sanitize_text(
                    f"test_file={td.get('file_path', '')} "
                    f"delta_assertions={_sql.as_int(td.get('delta_assertion_count'))} "
                    f"delta_skips={_sql.as_int(td.get('delta_skip_xfail_count'))} "
                    f"delta_mocks={_sql.as_int(td.get('delta_mock_count'))}"
                ),
            })
            if len(weakened) >= _MAX_JEV_CANDIDATES:
                break
    return weakened


def _collect_text_candidates(
    sources: Sequence[Any],
    *,
    field_key: str,
    id_prefix: str,
    observation_date: dt.date | None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for block in sources:
        if not isinstance(block, Sequence) or isinstance(block, str | bytes):
            continue
        for idx, item in enumerate(block):
            if len(out) >= _MAX_JEV_CANDIDATES:
                return out
            if isinstance(item, Mapping):
                if _is_after_observation_date(_item_ts(item), observation_date):
                    continue
                raw_text = str(item.get(field_key) or item.get("text") or "").strip()
                item_id = str(item.get("item_id") or f"{id_prefix}-{idx}")
            else:
                raw_text = str(item).strip()
                item_id = f"{id_prefix}-{idx}"
            cleaned = themes.sanitize_text(raw_text).strip()
            if cleaned:
                out.append({"item_id": themes.sanitize_text(item_id), field_key: cleaned})
    return out


def _derive_rule_candidates(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    sources: list[Any] = [extract_data.get("governance_rules")]
    ae18 = extract_data.get("ae18")
    if isinstance(ae18, Mapping):
        sources.append(ae18.get("governance_rules"))
        latest = _resolve_ae18_baseline_snapshot(ae18, observation_date)
        if isinstance(latest, Mapping):
            sources.append(latest.get("governance_rules"))
    git_block = extract_data.get("git")
    if isinstance(git_block, Mapping):
        sources.append(git_block.get("governance_rules"))
    return _collect_text_candidates(
        sources, field_key="rule_text", id_prefix="rule", observation_date=observation_date
    )


def _derive_comment_candidates(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    git_block = extract_data.get("git")
    if not isinstance(git_block, Mapping):
        return []
    sources: list[Any] = [git_block.get("comment_excerpts")]
    for commit in git_block.get("commits", ()):
        if isinstance(commit, Mapping) and not _is_after_observation_date(
            commit.get("commit_ts"), observation_date
        ):
            sources.append(commit.get("comment_excerpts") or commit.get("added_comments"))
    return _collect_text_candidates(
        sources, field_key="comment_excerpt", id_prefix="comment", observation_date=observation_date
    )


def _allowed_rule_paths_at_cutoff(
    extract_data: Mapping[str, Any], observation_date: dt.date | None
) -> set[str] | None:
    if observation_date is None:
        return None
    ae18 = extract_data.get("ae18")
    if not isinstance(ae18, Mapping):
        return None
    latest = ae18.get("latest_baseline")
    if not isinstance(latest, Mapping) or not _is_after_observation_date(
        latest.get("commit_ts"), observation_date
    ):
        return None
    resolved = _resolve_ae18_baseline_snapshot(ae18, observation_date)
    if resolved is None:
        return set()
    gov = resolved.get("governance_files")
    return {str(path) for path in gov} if isinstance(gov, Mapping) else set()


def _explicit_jev_item_excluded(
    action_id: str,
    item: Mapping[str, Any],
    observation_date: dt.date | None,
    future_shas: set[str],
    allowed_rule_paths: set[str] | None,
) -> bool:
    if _is_after_observation_date(_item_ts(item), observation_date):
        return True
    sha = str(item.get("commit_sha") or "").strip()
    item_id = str(item.get("item_id") or "")
    prefix = item_id.split(":", 1)[0].strip()
    if (sha and sha in future_shas) or (prefix and prefix in future_shas):
        return True
    if action_id == "rule_mechanizable" and allowed_rule_paths is not None:
        rel_path = item_id.rsplit(":L", 1)[0] if ":L" in item_id else item_id
        return rel_path not in allowed_rule_paths
    return False


def _jev_candidates_from_extract(
    extract_data: Mapping[str, Any],
    observation_date: dt.date | None = None,
) -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    future_shas = _future_commit_shas(extract_data, observation_date)
    allowed_rule_paths = _allowed_rule_paths_at_cutoff(extract_data, observation_date)
    explicit = extract_data.get("jev_candidates")
    if isinstance(explicit, Mapping):
        for k, v in explicit.items():
            action_id = str(k)
            if isinstance(v, Sequence) and not isinstance(v, str | bytes):
                items = [
                    dict(item)
                    for item in v
                    if isinstance(item, Mapping)
                    and not _explicit_jev_item_excluded(
                        action_id, item, observation_date, future_shas, allowed_rule_paths
                    )
                ]
                if items:
                    out[action_id] = items[:_MAX_JEV_CANDIDATES]
    derivations = (
        ("test_assertion_weakened", _derive_weakened_test_candidates),
        ("rule_mechanizable", _derive_rule_candidates),
        ("comment_value", _derive_comment_candidates),
    )
    for action_id, derive_fn in derivations:
        if action_id not in out and (derived := derive_fn(extract_data, observation_date)):
            out[action_id] = derived
    return out


def _fault_telemetry_available(extract_data: Mapping[str, Any]) -> bool:
    if extract_data.get("clickhouse_enriched") is False:
        return False
    block = extract_data.get("fault_linkage")
    if isinstance(block, Mapping):
        summary = block.get("summary")
        if isinstance(summary, Mapping) and summary.get("fault_evidence") == "git_only":
            return False
        if "telemetry_coverage_start" in block or "telemetry_coverage_end" in block:
            return bool(block.get("telemetry_coverage_start")) and bool(
                block.get("telemetry_coverage_end")
            )
    return True


def _collect_hook_events(
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]],
    bucket_name: str,
    *,
    observation_date: dt.date | None = None,
) -> list[dict[str, Any]]:
    return [
        ev
        for extract_bucket, payload in all_extracts
        for ev in _hook_events_from_extract(payload, bucket_name, extract_bucket, observation_date)
    ]


type _BucketExtractFields = tuple[
    dict[str, Any],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    str | None,
    dict[str, list[dict[str, Any]]],
    bool,
    list[dict[str, Any]],
]


def _extract_fields_for_bucket(
    extract_for_bucket: Mapping[str, Any] | None,
    *,
    observation_date: dt.date | None = None,
) -> _BucketExtractFields:
    if extract_for_bucket is None:
        return {}, [], [], [], None, {}, True, []
    faults, fault_cutoff = _fault_linkages_from_extract(extract_for_bucket, observation_date)
    raw_caveats = extract_for_bucket.get("caveats")
    extract_caveats = [
        dict(item)
        for item in (raw_caveats if isinstance(raw_caveats, list) else ())
        if isinstance(item, Mapping)
    ]
    return (
        _ae18_baseline_for_themes(extract_for_bucket, observation_date),
        _regime_markers_from_extract(extract_for_bucket, observation_date),
        _ast_snapshots_from_extract(extract_for_bucket, observation_date),
        faults,
        fault_cutoff,
        _jev_candidates_from_extract(extract_for_bucket, observation_date),
        _fault_telemetry_available(extract_for_bucket),
        extract_caveats,
    )


def _index_extract_inputs(
    extract_data: Mapping[str, Any] | None,
    extract_by_bucket: Mapping[str, Mapping[str, Any]] | None,
) -> tuple[dict[str, Mapping[str, Any]], list[tuple[str, Mapping[str, Any]]]]:
    indexed: dict[str, Mapping[str, Any]] = {}
    all_extracts: list[tuple[str, Mapping[str, Any]]] = []
    seen_ids: set[int] = set()
    entries: list[tuple[Any, Any]] = []
    if isinstance(extract_by_bucket, Mapping):
        entries.extend(extract_by_bucket.items())
    if isinstance(extract_data, Mapping):
        entries.append(("", extract_data))
    for raw_key, payload in entries:
        if not isinstance(payload, Mapping):
            continue
        b_name = str(raw_key or payload.get("project_bucket") or "").strip()
        if b_name:
            indexed[b_name] = payload
        if id(payload) not in seen_ids:
            seen_ids.add(id(payload))
            all_extracts.append((b_name, payload))
    return indexed, all_extracts
