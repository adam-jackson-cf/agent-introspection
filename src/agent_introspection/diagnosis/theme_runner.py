"""Stage 2 ClickHouse-to-ThemePacket runner (TH-01..TH-12 with AE-19 trend gating)."""

from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from agent_introspection.diagnosis import _sql, attribution_guard, extract_bridges, themes
from agent_introspection.diagnosis.theme_audits import (
    _audit_hook_otel_parity as _audit_hook_otel_parity,
    _audit_tool_completeness as _audit_tool_completeness,
    _labeler_version_regime_markers as _labeler_version_regime_markers,
    _probe_runs_sql as _probe_runs_sql,
    _theme_probe_runs as _theme_probe_runs,
    _theme_telemetry_audit as _theme_telemetry_audit,
)
from agent_introspection.diagnosis.theme_drift import _compute_bucket_drift_status
from agent_introspection.diagnosis.theme_extracts import (
    _ae18_baseline_for_themes as _ae18_baseline_for_themes,
    _ast_snapshots_from_extract as _ast_snapshots_from_extract,
    _collect_hook_events,
    _extract_bridge_buckets,
    _extract_fields_for_bucket,
    _fault_linkages_from_extract as _fault_linkages_from_extract,
    _hook_events_from_extract as _hook_events_from_extract,
    _index_extract_inputs,
    _jev_candidates_from_extract as _jev_candidates_from_extract,
    _regime_markers_from_extract as _regime_markers_from_extract,
)
from agent_introspection.diagnosis.theme_queries import (
    _attach_task_tool_outcomes,
    _hygiene_clause,
    _safety_source_exceeds_snapshot,
    _theme_error_clusters,
    _theme_hook_executions,
    _theme_instruction_loads,
    _theme_safety_daily,
    _theme_safety_events,
    _theme_sidecar_judges as _theme_sidecar_judges,
    _theme_sidecar_judges_sql as _theme_sidecar_judges_sql,
    _theme_task_rows as _theme_task_rows,
    _theme_task_tool_outcomes_sql as _theme_task_tool_outcomes_sql,
    _theme_tasks_sql as _theme_tasks_sql,
    _theme_tools_sql,
    _ThemeFilterSpec as _ThemeFilterSpec,
)
from agent_introspection.diagnosis.theme_rollups import (
    _MIN_TREND_LOOKBACK_DAYS,
    _aggregate_rollups_by_day as _aggregate_rollups_by_day,
    _daily_series_from_rollups as _daily_series_from_rollups,
    _filter_rollups_to_requested_window,
    _merge_regime_markers,
    _range_exceeds_snapshot_window,
    _row_assistant_corrections as _row_assistant_corrections,
    _telemetry_share_regime_markers,
    _theme_rollup_rows,
    _theme_rollup_rows_sql as _theme_rollup_rows_sql,
    _uses_longitudinal_rollups,
    compute_portfolio_theme_health,
)
from agent_introspection.facts import project_buckets, store as facts


def _as_of_cutoff(as_of: dt.date | str | None) -> tuple[dt.date, str] | None:
    if isinstance(as_of, dt.datetime):
        utc_dt = (
            as_of.astimezone(dt.UTC) if as_of.tzinfo is not None else as_of.replace(tzinfo=dt.UTC)
        )
        return utc_dt.date(), utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    if isinstance(as_of, dt.date):
        return as_of, f"{as_of.isoformat()}T23:59:59Z"
    if isinstance(as_of, str) and as_of.strip():
        text = as_of.strip()
        try:
            parsed_date = dt.date.fromisoformat(text)
            return parsed_date, f"{parsed_date.isoformat()}T23:59:59Z"
        except ValueError:
            epoch = themes.parse_iso_utc(text)
            if epoch is None:
                raise ValueError(f"invalid as_of date: {as_of!r}") from None
            utc_dt = dt.datetime.fromtimestamp(epoch, dt.UTC)
            return utc_dt.date(), utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    return None


def _resolve_observation_window(
    as_of: dt.date | str | None,
    since: str | None,
    until: str | None,
) -> tuple[dt.date, str | None, str | None]:
    canon_since = (
        extract_bridges.canonicalize_iso_bound(since, end_of_day=False, field_name="since")
        if since
        else None
    )
    canon_until = (
        extract_bridges.canonicalize_iso_bound(until, end_of_day=True, field_name="until")
        if until
        else None
    )
    as_of_pair = _as_of_cutoff(as_of)
    if as_of_pair is not None and canon_until is not None:
        as_of_date, as_of_iso = as_of_pair
        as_of_epoch = themes.parse_iso_utc(as_of_iso)
        until_epoch = themes.parse_iso_utc(canon_until)
        if as_of_epoch is not None and until_epoch is not None and as_of_epoch < until_epoch:
            return as_of_date, canon_since, as_of_iso
        until_date = dt.datetime.fromtimestamp(until_epoch or 0.0, dt.UTC).date()
        return min(as_of_date, until_date), canon_since, canon_until
    if as_of_pair is not None:
        return as_of_pair[0], canon_since, as_of_pair[1]
    if canon_until is not None:
        until_epoch = themes.parse_iso_utc(canon_until)
        assert until_epoch is not None
        return dt.datetime.fromtimestamp(until_epoch, dt.UTC).date(), canon_since, canon_until
    return dt.datetime.now(dt.UTC).date(), canon_since, None


def _observation_date(as_of: dt.date | str | None, until: str | None) -> dt.date:
    obs_date, _, _ = _resolve_observation_window(as_of, None, until)
    return obs_date


@dataclass(frozen=True)
class _ThemeBuildContext:
    windows_meta: Mapping[str, Any]
    observation_date: dt.date
    extracts_by_bucket: Mapping[str, Mapping[str, Any]]
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]]
    extra_caveats: Sequence[dict[str, str]]
    telemetry_audits: Mapping[str, Mapping[str, Any]] = field(default_factory=dict)
    error_clusters_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(
        default_factory=dict
    )
    safety_events_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    safety_daily_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    safety_telemetry_available: bool = True
    safety_daily_available: bool = True
    safety_caveats: Sequence[dict[str, str]] = ()
    safety_daily_caveats: Sequence[dict[str, str]] = ()
    instruction_loads_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(
        default_factory=dict
    )
    hook_executions_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(
        default_factory=dict
    )
    probe_rows: Sequence[Mapping[str, Any]] = ()
    rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)
    window_rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(
        default_factory=dict
    )
    label_markers_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]] = field(default_factory=dict)


def _build_bucket_data(
    name: str,
    task_rows: Sequence[Mapping[str, Any]],
    tool_rows: Sequence[Mapping[str, Any]],
    judge_rows: Sequence[Mapping[str, Any]],
    ctx: _ThemeBuildContext,
) -> themes.BucketData:
    rollup_rows = ctx.rollups_by_bucket.get(name, ())
    bucket_class = next(
        (str(t["bucket_class"]) for t in task_rows if t.get("bucket_class")),
        next((str(r["bucket_class"]) for r in rollup_rows if r.get("bucket_class")), ""),
    )
    (
        ae18_base,
        git_markers,
        ast_snaps,
        faults,
        fault_cutoff,
        jev_cands,
        telemetry_available,
        extract_caveats,
    ) = _extract_fields_for_bucket(
        ctx.extracts_by_bucket.get(name),
        observation_date=ctx.observation_date,
    )
    telemetry_markers = _telemetry_share_regime_markers(task_rows, rollup_rows)
    label_markers = ctx.label_markers_by_bucket.get(name, ())
    markers = _merge_regime_markers(git_markers, telemetry_markers, label_markers)
    drift_status = _compute_bucket_drift_status(
        task_rows,
        windows_meta=ctx.windows_meta,
        observation_date=ctx.observation_date,
        probe_rows=ctx.probe_rows,
    )
    daily_series: dict[str, list[dict[str, Any]]] = (
        _daily_series_from_rollups(
            name,
            rollup_rows,
            ctx.safety_daily_by_bucket.get(name, ()) if ctx.safety_daily_available else (),
        )
        if rollup_rows
        else {}
    )
    if not ctx.safety_daily_available:
        daily_series.pop("TH-13", None)
    return themes.BucketData(
        project_bucket=name,
        bucket_class=bucket_class,
        windows=dict(ctx.windows_meta),
        ae18_baseline=ae18_base,
        regime_markers=markers,
        tasks=task_rows,
        tool_calls=tool_rows,
        ast_snapshots=ast_snaps,
        fault_linkages=faults,
        fault_observation_cutoff=fault_cutoff,
        fault_telemetry_available=telemetry_available,
        hook_events=_collect_hook_events(
            ctx.all_extracts, name, observation_date=ctx.observation_date
        ),
        hook_executions=ctx.hook_executions_by_bucket.get(name, ()),
        instruction_loads=ctx.instruction_loads_by_bucket.get(name, ()),
        error_clusters=ctx.error_clusters_by_bucket.get(name, ()),
        drift_status=drift_status,
        sidecar_judges=judge_rows,
        safety_events=ctx.safety_events_by_bucket.get(name, ()),
        safety_daily_rows=ctx.safety_daily_by_bucket.get(name, ()),
        safety_telemetry_available=ctx.safety_telemetry_available,
        safety_daily_available=ctx.safety_daily_available,
        safety_caveats=ctx.safety_caveats,
        safety_daily_caveats=ctx.safety_daily_caveats,
        telemetry_audit=dict(ctx.telemetry_audits.get(name, {})),
        daily_series=daily_series,
        rollup_rows=ctx.window_rollups_by_bucket.get(name, ()),
        jev_candidates=jev_cands,
        extra_caveats=[*ctx.extra_caveats, *extract_caveats],
    )


def _group_rows_by_bucket(rows: Sequence[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        grouped[str(row.get("project_bucket") or "unattributed")].append(row)
    return grouped


def _resolve_bucket_class(
    name: str,
    tasks_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    extracts_by_bucket: Mapping[str, Mapping[str, Any]],
) -> str:
    for row in tasks_by_bucket.get(name, ()):
        if row.get("bucket_class"):
            return str(row["bucket_class"])
    for row in rollups_by_bucket.get(name, ()):
        if row.get("bucket_class"):
            return str(row["bucket_class"])
    payload = extracts_by_bucket.get(name)
    if isinstance(payload, Mapping) and payload.get("bucket_class"):
        return str(payload["bucket_class"])
    return project_buckets.bucket_class_for(name)


def _bucket_matches_class_filter(
    name: str,
    allowed_classes: set[str],
    tasks_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    extracts_by_bucket: Mapping[str, Mapping[str, Any]],
) -> bool:
    if not allowed_classes:
        return True
    bclass = _resolve_bucket_class(name, tasks_by_bucket, rollups_by_bucket, extracts_by_bucket)
    return bclass in allowed_classes


def _explicit_extract_buckets(
    bucket: str,
    extracts_by_bucket: Mapping[str, Mapping[str, Any]],
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]],
) -> set[str]:
    names: set[str] = set()
    for eb in extracts_by_bucket:
        if eb and (not bucket or bucket == eb):
            names.add(eb)
    for _, payload in all_extracts:
        for bridge_bucket in _extract_bridge_buckets(payload):
            if not bucket or bucket == bridge_bucket:
                names.add(bridge_bucket)
    return names


def _bucket_has_tasks(
    name: str,
    tasks_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    rollups_by_bucket: Mapping[str, Sequence[Mapping[str, Any]]],
    *,
    allow_rollup_only: bool,
) -> bool:
    if any(_sql.as_int(row.get("is_subagent")) == 0 for row in tasks_by_bucket.get(name, ())):
        return True
    if allow_rollup_only:
        return sum(_sql.as_int(row.get("tasks")) for row in rollups_by_bucket.get(name, ())) > 0
    return False


def _collect_bucket_names(
    bucket: str,
    sources: Sequence[Mapping[str, Any]],
    extracts_by_bucket: Mapping[str, Mapping[str, Any]],
    all_extracts: Sequence[tuple[str, Mapping[str, Any]]],
) -> set[str]:
    names: set[str] = set()
    for src in sources:
        names.update(src)
    names.update(_explicit_extract_buckets(bucket, extracts_by_bucket, all_extracts))
    if bucket and not names:
        names.add(bucket)
    return names


def _resolve_theme_selection(
    theme_ids: Sequence[str],
    window_mode: str,
    safety_tier: str,
) -> list[str]:
    if window_mode not in {"calendar", "active_days"}:
        raise ValueError("window_mode must be 'calendar' or 'active_days'")
    if safety_tier not in {"", "all", "compromise", "test_fixture_warning"}:
        raise ValueError(f"unknown safety_tier: {safety_tier!r}")
    selected_themes = list(theme_ids) if theme_ids else list(themes.THEME_REGISTRY)
    unknown = [tid for tid in selected_themes if tid not in themes.THEME_REGISTRY]
    if unknown:
        raise ValueError(f"unknown theme_id(s): {', '.join(unknown)}")
    return selected_themes


def _load_safety_daily_state(
    run: facts.SqlRunner,
    spec: _ThemeFilterSpec,
    bucket: str,
    window_opts: tuple[dt.date, int, bool],
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, str]], bool, int | None]:
    observation_date, lookback_days, unbounded_active = window_opts
    unbounded_query = unbounded_active and not spec.since
    by_bucket, caveats = _theme_safety_daily(
        run,
        spec,
        bucket,
        lookback_days=lookback_days,
        unbounded_lookback=unbounded_query,
    )
    available = not any(c.get("code") == "safety_daily_unavailable" for c in caveats)
    if not available:
        return by_bucket, caveats, False, None
    if spec.since:
        try:
            since_day = dt.date.fromisoformat(spec.since[:10])
            return (
                by_bucket,
                caveats,
                True,
                max(lookback_days, (observation_date - since_day).days + 1),
            )
        except ValueError:
            return by_bucket, caveats, True, lookback_days
    return by_bucket, caveats, True, lookback_days


def _default_theme_hygiene(
    hygiene: str,
    *,
    bucket: str,
    bucket_class: str,
    include_unattributed: bool,
) -> str:
    if hygiene or bucket_class not in ("", "code_generation", "prose_generation"):
        return hygiene
    if bucket == "unattributed" or include_unattributed:
        return "structural_clean"
    return "clean_interactive"


def theme_packets(  # ruff: ignore[too-many-parameters, too-many-locals]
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
    jev_runner: themes.JevSliceRunner | None = None,
    extra_caveats: Sequence[dict[str, str]] = (),
    database: str = facts.DATABASE,
    as_of: dt.date | str | None = None,
    portfolio: bool = False,
    safety_families: Sequence[str] = (),
    exclude_pii: bool = False,
    safety_tier: str = "all",
) -> dict[str, Any]:
    """Stage 2 deterministic TH-01..TH-13 theme packets with AE-19 trend gating."""
    db = _sql.validate_db(database)
    for name, value in (("days", days), ("recent_days", recent_days), ("prior_days", prior_days)):
        _sql.validate_positive(name, value)
    selected_themes = _resolve_theme_selection(theme_ids, window_mode, safety_tier)
    allowed_classes = set(
        project_buckets.expand_bucket_class_filter(
            bucket_class, include_unattributed=include_unattributed
        )
    )

    observation_date, effective_since, effective_until = _resolve_observation_window(
        as_of, since, until
    )
    effective_hygiene = _default_theme_hygiene(
        hygiene,
        bucket=bucket,
        bucket_class=bucket_class,
        include_unattributed=include_unattributed,
    )
    spec = _ThemeFilterSpec(
        days=days,
        database=db,
        harness=harness,
        since=effective_since,
        until=effective_until,
        hygiene=effective_hygiene,
        bucket_class=bucket_class,
        include_unattributed=include_unattributed,
        safety_families=tuple(safety_families),
        exclude_pii=exclude_pii,
        safety_tier=safety_tier or "all",
    )
    _hygiene_clause(spec)
    tasks_by_bucket = _group_rows_by_bucket(
        _attach_task_tool_outcomes(
            run,
            spec,
            _theme_task_rows(run, spec, bucket),
            bucket,
        )
    )
    tools_by_bucket = _group_rows_by_bucket(_sql.query_rows(run, _theme_tools_sql(spec, bucket)))
    judges_by_bucket, judge_caveats = _theme_sidecar_judges(run, spec, bucket)
    audits_by_bucket = _theme_telemetry_audit(run, spec, bucket)
    clusters_by_bucket = (
        _theme_error_clusters(run, spec, bucket) if "TH-03" in selected_themes else {}
    )
    instruction_loads_by_bucket = (
        _theme_instruction_loads(run, spec, bucket) if "TH-02" in selected_themes else {}
    )
    hook_executions_by_bucket = (
        _theme_hook_executions(run, spec, bucket) if "TH-10" in selected_themes else {}
    )
    safety_events_by_bucket, safety_caveats = (
        _theme_safety_events(
            run,
            spec,
            bucket,
            use_live=_safety_source_exceeds_snapshot(spec, observation_date=observation_date),
        )
        if "TH-13" in selected_themes
        else ({}, [])
    )
    probe_rows = _theme_probe_runs(run, spec, recent_days) if "TH-04" in selected_themes else []
    label_markers = _labeler_version_regime_markers(run, spec, bucket)
    exceeds_snapshot = _range_exceeds_snapshot_window(spec, observation_date)
    trend_lookback = max(recent_days + prior_days, _MIN_TREND_LOOKBACK_DAYS)
    effective_lookback = trend_lookback if spec.since else max(days, trend_lookback)
    unbounded_active = window_mode == "active_days" and not spec.since
    rollups_by_bucket: dict[str, list[dict[str, Any]]] = {}
    rollup_caveats: list[dict[str, str]] = []
    if portfolio or _uses_longitudinal_rollups(
        spec,
        observation_date,
        trend_lookback_days=trend_lookback,
        window_mode=window_mode,
    ):
        rollups_by_bucket, rollup_caveats = _theme_rollup_rows(
            run,
            spec,
            bucket,
            lookback_days=effective_lookback,
            unbounded_lookback=unbounded_active,
        )
    (
        safety_daily_by_bucket,
        safety_daily_caveats,
        safety_daily_available,
        safety_daily_baseline_days,
    ) = (
        _load_safety_daily_state(
            run,
            spec,
            bucket,
            (
                observation_date,
                effective_lookback,
                unbounded_active,
            ),
        )
        if portfolio or "TH-13" in selected_themes
        else ({}, [], True, None)
    )

    window_rollups_by_bucket: dict[str, list[Mapping[str, Any]]] = {}
    if exceeds_snapshot and rollups_by_bucket:
        for bname, rrows in rollups_by_bucket.items():
            filtered_rrows = _filter_rollups_to_requested_window(rrows, spec, observation_date)
            if filtered_rrows:
                window_rollups_by_bucket[bname] = filtered_rrows

    extracts_by_bucket, all_extracts = _index_extract_inputs(extract_data, extract_by_bucket)
    explicit_buckets = _explicit_extract_buckets(bucket, extracts_by_bucket, all_extracts)
    if bucket:
        explicit_buckets.add(bucket)
    raw_bucket_names = _collect_bucket_names(
        bucket,
        (
            tasks_by_bucket,
            tools_by_bucket,
            judges_by_bucket,
            audits_by_bucket,
            safety_events_by_bucket,
            rollups_by_bucket,
        ),
        extracts_by_bucket,
        all_extracts,
    )
    bucket_names = {
        name
        for name in raw_bucket_names
        if _bucket_matches_class_filter(
            name,
            allowed_classes,
            tasks_by_bucket,
            rollups_by_bucket,
            extracts_by_bucket,
        )
        and (
            name in explicit_buckets
            or _bucket_has_tasks(
                name,
                tasks_by_bucket,
                rollups_by_bucket,
                allow_rollup_only=exceeds_snapshot,
            )
        )
    }
    ctx = _ThemeBuildContext(
        windows_meta={
            "days": days,
            "recent_days": recent_days,
            "baseline_days": prior_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
            **(
                {"safety_daily_baseline_days": safety_daily_baseline_days}
                if safety_daily_baseline_days is not None
                else {}
            ),
        },
        observation_date=observation_date,
        extracts_by_bucket=extracts_by_bucket,
        all_extracts=all_extracts,
        extra_caveats=[*extra_caveats, *judge_caveats, *rollup_caveats],
        telemetry_audits=audits_by_bucket,
        error_clusters_by_bucket=clusters_by_bucket,
        safety_events_by_bucket=safety_events_by_bucket,
        safety_daily_by_bucket=safety_daily_by_bucket,
        safety_telemetry_available=not any(
            c.get("code") == "safety_events_unavailable" for c in safety_caveats
        ),
        safety_daily_available=safety_daily_available,
        safety_caveats=safety_caveats,
        safety_daily_caveats=safety_daily_caveats,
        instruction_loads_by_bucket=instruction_loads_by_bucket,
        hook_executions_by_bucket=hook_executions_by_bucket,
        probe_rows=probe_rows,
        rollups_by_bucket=rollups_by_bucket,
        window_rollups_by_bucket=window_rollups_by_bucket,
        label_markers_by_bucket=label_markers,
    )
    bucket_models = [
        _build_bucket_data(
            name,
            tasks_by_bucket.get(name, []),
            tools_by_bucket.get(name, []),
            judges_by_bucket.get(name, []),
            ctx,
        )
        for name in sorted(bucket_names)
    ]
    packets = themes.build_all_theme_packets(
        bucket_models,
        theme_ids=selected_themes,
        trend_gate=themes.make_trend_gate(window_mode, as_of=observation_date),
        jev_runner=jev_runner,
    )
    top_caveats: list[dict[str, Any]] = [
        *safety_caveats,
        *safety_daily_caveats,
        *attribution_guard.attribution_completeness_caveats(
            run,
            database=db,
            days=days,
            harness=harness,
            include_unattributed=include_unattributed or bucket_class == "unattributed",
            bucket=bucket,
        ),
    ]
    result: dict[str, Any] = {
        "schema_version": themes.THEME_PACKET_SCHEMA_VERSION,
        "window_days": days,
        "windows": {
            "recent_days": recent_days,
            "prior_days": prior_days,
            "window_mode": window_mode,
            "as_of": observation_date.isoformat(),
        },
        "filters": {
            "bucket": bucket,
            "bucket_class": bucket_class,
            "include_unattributed": include_unattributed,
            "themes": selected_themes,
            "harness": harness,
            "since": since,
            "until": until,
            "hygiene": effective_hygiene,
            "safety_tier": safety_tier or "all",
        },
        "jev_enabled": jev_runner is not None,
        "bucket_count": len(packets),
        "packets": packets,
        **({"data_caveats": [dict(c) for c in top_caveats]} if top_caveats else {}),
    }
    if portfolio:
        matched = {
            b
            for b in (*rollups_by_bucket, *safety_daily_by_bucket)
            if _bucket_matches_class_filter(
                b, allowed_classes, tasks_by_bucket, rollups_by_bucket, extracts_by_bucket
            )
        }
        all_rollup_rows = [
            row for b, rrows in rollups_by_bucket.items() if b in matched for row in rrows
        ]
        all_safety_daily_rows = [
            row for b, srows in safety_daily_by_bucket.items() if b in matched for row in srows
        ]
        result["portfolio_theme_health"] = compute_portfolio_theme_health(
            all_rollup_rows,
            safety_daily_rows=all_safety_daily_rows,
            safety_daily_available=safety_daily_available,
            safety_daily_caveats=safety_daily_caveats,
            pocket_days=recent_days,
            window_mode=window_mode,
            recent_days=recent_days,
            prior_days=prior_days,
            as_of=observation_date,
        )
    return result
