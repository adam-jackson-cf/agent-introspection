"""ClickHouse-backed spool, hook-freshness, and harness-attribution diagnostics for doctor."""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Final, cast

from agent_introspection.facts import store as facts
from agent_introspection.host import doctor_harness, profiles
from agent_introspection.host.doctor_harness import Check, check

SPOOL_GAP_FLOOR: Final = 2
SPOOL_GAP_FRACTION: Final = 0.02
HOOK_OUTAGE_LAG_SECONDS: Final = 24 * 3600
HOOK_FRESHNESS_WINDOW_DAYS: Final = 7
ATTRIBUTION_WINDOW_DAYS: Final = 7
ATTRIBUTION_MIN_TASKS_7D: Final = 10
ATTRIBUTION_MIN_TASKS_24H: Final = 5
ATTRIBUTION_WARN_RATIO: Final = 0.80
_RELAY_CLI_PREFIX: Final = "relay-"

_PIPELINE_RAW_SPOOL_SQL: Final = (
    "SELECT host, reported_at, age_seconds, state, "
    "pending, rejected, oldest_pending_seconds, "
    "last_error_class, cli_version, "
    "hooks_sent, hooks_received, hooks_loaded "
    f"FROM {facts.DATABASE}.pipeline_raw_spool "
    "ORDER BY host FORMAT JSONEachRow"
)

_HOOK_FRESHNESS_SQL: Final = (
    "SELECT source, key, count_24h, count_7d, latest_epoch, latest FROM ("
    "SELECT 'spans' AS source, toString(harness) AS key, "
    "countIf(ts > now() - INTERVAL 1 DAY) AS count_24h, "
    "count() AS count_7d, "
    "toUnixTimestamp(max(ts)) AS latest_epoch, "
    "toString(max(ts)) AS latest "
    f"FROM {facts.DATABASE}.spans FINAL "
    "WHERE ts > now() - INTERVAL {days} DAY AND harness IN ({harnesses}) "
    "GROUP BY harness "
    "UNION ALL "
    "SELECT 'hook_events' AS source, toString(producer) AS key, "
    "countIf(occurred_at > now() - INTERVAL 1 DAY) AS count_24h, "
    "countIf(occurred_at > now() - INTERVAL {days} DAY) AS count_7d, "
    "toUnixTimestamp(max(occurred_at)) AS latest_epoch, "
    "toString(max(occurred_at)) AS latest "
    f"FROM {facts.DATABASE}.hook_events FINAL "
    "WHERE producer IN ({producers}) "
    "GROUP BY producer"
    ") ORDER BY source, key FORMAT JSONEachRow"
)

_HARNESS_ATTRIBUTION_SQL: Final = (
    "SELECT toString(harness) AS harness, "
    "countIf(start_ts > now() - INTERVAL 1 DAY) AS tasks_24h, "
    "countIf(start_ts > now() - INTERVAL 1 DAY "
    "AND (bucket_class = 'unattributed' OR project_bucket = 'unattributed')) "
    "AS unattributed_24h, "
    "count() AS tasks_7d, "
    "countIf(bucket_class = 'unattributed' OR project_bucket = 'unattributed') "
    "AS unattributed_7d "
    f"FROM {facts.DATABASE}.task_diagnostics_snapshot FINAL "
    "WHERE start_ts > now() - INTERVAL {days} DAY "
    "AND is_subagent = 0 AND harness != '' "
    "GROUP BY harness "
    "ORDER BY harness FORMAT JSONEachRow"
)


def _parse_rows(raw: str) -> list[dict[str, Any]]:
    return [cast(dict[str, Any], json.loads(line)) for line in raw.splitlines() if line.strip()]


def _to_optional_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value) if math.isfinite(value) else None
    text = str(value).strip()
    if not text:
        return None
    try:
        return int(text)
    except ValueError:
        return None


def _has_count_gap(expected: int | None, actual: int | None) -> bool:
    if expected is None or actual is None:
        return False
    return expected - actual > max(SPOOL_GAP_FLOOR, math.ceil(expected * SPOOL_GAP_FRACTION))


def _delivery_gap_stage(sent: int | None, received: int | None, loaded: int | None) -> str:
    signoz_gap = _has_count_gap(sent, received)
    facts_gap = _has_count_gap(received, loaded)
    if signoz_gap and facts_gap:
        return "signoz_and_facts"
    if signoz_gap:
        return "signoz"
    if facts_gap:
        return "facts_store"
    return ""


def is_legacy_cli_version(cli_version: str) -> bool:
    """Return True when a reporting host's cli_version predates relay-batch/1 (`relay-*`)."""
    version = cli_version.strip()
    return bool(version) and not version.startswith(_RELAY_CLI_PREFIX)


def _spool_host_issues(
    *,
    state: str,
    delivery_gap_stage: str,
    rejected: int | None,
    last_error_class: str,
    cli_version: str,
) -> list[str]:
    issues: list[str] = []
    if state == "unknown":
        issues.append("heartbeat stale (unknown)")
    if delivery_gap_stage:
        issues.append(f"delivery_gap ({delivery_gap_stage})")
    if rejected is not None and rejected > 0:
        issues.append(f"{rejected} rejected")
    if last_error_class:
        issues.append(f"last error {last_error_class}")
    if is_legacy_cli_version(cli_version):
        issues.append(f"legacy cli_version {cli_version}")
    return issues


def _evaluate_spool_host(row: Mapping[str, Any]) -> dict[str, Any]:
    host = str(row.get("host") or "").strip() or "(unknown)"
    state = str(row.get("state") or "").strip()
    rejected = _to_optional_int(row.get("rejected"))
    last_error = str(row.get("last_error_class") or "").strip()
    cli_version = str(row.get("cli_version") or "").strip()
    stage = _delivery_gap_stage(
        _to_optional_int(row.get("hooks_sent")),
        _to_optional_int(row.get("hooks_received")),
        _to_optional_int(row.get("hooks_loaded")),
    )
    issues = _spool_host_issues(
        state=state,
        delivery_gap_stage=stage,
        rejected=rejected,
        last_error_class=last_error,
        cli_version=cli_version,
    )
    return {
        "host": host,
        "state": state,
        "pending": _to_optional_int(row.get("pending")),
        "rejected": rejected,
        "last_error_class": last_error,
        "cli_version": cli_version,
        "legacy_cli_version": is_legacy_cli_version(cli_version),
        "delivery_gap": bool(stage),
        "delivery_gap_stage": stage,
        "issues": issues,
    }


def fleet_spool_summary(run: facts.SqlRunner) -> dict[str, Any] | None:
    """Query `introspection.pipeline_raw_spool` across reporting hosts, skipping on error."""
    try:
        rows = _parse_rows(run(_PIPELINE_RAW_SPOOL_SQL))
    except (facts.FactsError, ValueError, KeyError):
        return None
    hosts = [_evaluate_spool_host(row) for row in rows]
    exceptions = [entry for entry in hosts if entry["issues"]]
    return {"hosts": hosts, "exceptions": exceptions}


def fleet_spool_findings(
    fleet: Mapping[str, Any], cmd: Callable[[str], str]
) -> tuple[str, list[str], dict[str, object]]:
    """Build detail suffix, fix strings, and extra fields from `fleet_spool_summary`."""
    hosts = cast(list[dict[str, Any]], fleet.get("hosts", []))
    exceptions = cast(list[dict[str, Any]], fleet.get("exceptions", []))
    if not hosts:
        return "", [], {}
    extra: dict[str, object] = {"fleet_hosts": hosts}
    if not exceptions:
        return f"; {len(hosts)} fleet host(s) reporting", [], extra
    extra["fleet_exceptions"] = exceptions
    parts = [f"{item['host']} ({', '.join(item['issues'])})" for item in exceptions]
    detail_suffix = f"; fleet spool exceptions: {'; '.join(parts)}"
    fixes: list[str] = []
    if any(item["legacy_cli_version"] for item in exceptions):
        fixes.append(
            f"upgrade legacy host runtime(s) with `{cmd('relay install')}` "
            "(gateway requires schema agent-introspection.relay-batch/1)"
        )
    if any(
        item["state"] == "unknown"
        or item["delivery_gap"]
        or (item["rejected"] or 0) > 0
        or item["last_error_class"]
        for item in exceptions
    ):
        fixes.append(
            f"inspect affected host(s) with `{cmd('relay doctor')}` and `{cmd('relay flush')}`"
        )
    return detail_suffix, fixes, extra


def _hook_producer_pairs() -> list[tuple[str, str, str]]:
    registry = facts.load_registry()
    known = profiles.load_profiles(registry)
    return [
        (profile.hook_adapter, harness, profile.key)
        for profile in known
        if profile.hook_adapter
        for harness in profile.registry_keys
    ]


def _format_outage_reason(entry: Mapping[str, Any]) -> str:
    harness = str(entry["harness"])
    producer = str(entry["producer"])
    spans_24h = int(entry["spans_24h"])
    spans_7d = int(entry["spans_7d"])
    hooks_24h = int(entry["hooks_24h"])
    latest_hook = str(entry["latest_hook"])
    lag = entry["hook_lag_seconds"]
    span_note = f"{spans_24h} spans in 24h ({spans_7d} in {HOOK_FRESHNESS_WINDOW_DAYS}d)"
    if not latest_hook:
        return f"{harness} ({producer}): {span_note} but 0 hook_events recorded"
    lag_note = (
        f", {doctor_harness.age(float(lag))} behind latest span"
        if isinstance(lag, int) and lag > 0
        else ""
    )
    return (
        f"{harness} ({producer}): {span_note} but {hooks_24h} hook_events in 24h "
        f"(last hook {latest_hook}{lag_note})"
    )


def _evaluate_hook_producer(
    spec: tuple[str, str, str],
    spans_map: Mapping[str, Mapping[str, Any]],
    hooks_map: Mapping[str, Mapping[str, Any]],
) -> dict[str, Any]:
    producer, harness, profile_key = spec
    span = spans_map.get(harness) or {}
    hook = hooks_map.get(producer) or {}
    spans_24h = _to_optional_int(span.get("count_24h")) or 0
    spans_7d = _to_optional_int(span.get("count_7d")) or 0
    hooks_24h = _to_optional_int(hook.get("count_24h")) or 0
    hooks_7d = _to_optional_int(hook.get("count_7d")) or 0
    span_epoch = _to_optional_int(span.get("latest_epoch")) or 0
    hook_epoch = _to_optional_int(hook.get("latest_epoch")) or 0
    lag_seconds = max(span_epoch - hook_epoch, 0) if (span_epoch > 0 and hook_epoch > 0) else None
    outage = spans_7d > 0 and (
        (spans_24h > 0 and hooks_24h == 0)
        or hooks_7d == 0
        or (lag_seconds is not None and lag_seconds > HOOK_OUTAGE_LAG_SECONDS)
    )
    return {
        "producer": producer,
        "harness": harness,
        "profile": profile_key,
        "spans_24h": spans_24h,
        "spans_7d": spans_7d,
        "latest_span": str(span.get("latest") or ""),
        "hooks_24h": hooks_24h,
        "hooks_7d": hooks_7d,
        "latest_hook": str(hook.get("latest") or ""),
        "hook_lag_seconds": lag_seconds,
        "outage": outage,
    }


def hook_freshness_check(run: facts.SqlRunner, *, config_path: Path | None = None) -> Check:
    """Check per-producer `hook_events` freshness against active `spans` to flag outages."""
    pairs = _hook_producer_pairs()
    if not pairs:
        return check("hook_freshness", "pass", "no hook-adapter harnesses registered")
    harnesses_sql = ", ".join(facts.sql_string(harness) for _, harness, _ in pairs)
    producers_sql = ", ".join(facts.sql_string(producer) for producer, _, _ in pairs)
    sql = _HOOK_FRESHNESS_SQL.format(
        days=HOOK_FRESHNESS_WINDOW_DAYS,
        harnesses=harnesses_sql,
        producers=producers_sql,
    )
    try:
        rows = _parse_rows(run(sql))
    except (facts.FactsError, ValueError, KeyError) as exc:
        return check("hook_freshness", "info", f"not checked: {type(exc).__name__}")
    spans_map = {str(row.get("key") or ""): row for row in rows if row.get("source") == "spans"}
    hooks_map = {
        str(row.get("key") or ""): row for row in rows if row.get("source") == "hook_events"
    }
    evaluated = [_evaluate_hook_producer(spec, spans_map, hooks_map) for spec in pairs]
    outages = [entry for entry in evaluated if entry["outage"]]
    if outages:
        reasons = "; ".join(_format_outage_reason(entry) for entry in outages)
        affected_profiles = list(dict.fromkeys(str(entry["profile"]) for entry in outages))
        reconfigure = " and ".join(
            f"`{doctor_harness.cli_command(f'harness configure {key}', config_path)}`"
            for key in affected_profiles
        )
        return check(
            "hook_freshness",
            "warn",
            f"active hook outage: {reasons}",
            f"verify the hook plugin/relay wiring and rerun {reconfigure}",
            outages=outages,
            producers=evaluated,
        )
    active = [str(entry["harness"]) for entry in evaluated if int(entry["spans_7d"]) > 0]
    if active:
        return check(
            "hook_freshness",
            "pass",
            f"all active hook producers fresh ({', '.join(active)})",
            producers=evaluated,
        )
    return check(
        "hook_freshness",
        "pass",
        f"no active hook-harness outages in the last {HOOK_FRESHNESS_WINDOW_DAYS} days",
        producers=evaluated,
    )


def _harness_profile_map() -> dict[str, str]:
    registry = facts.load_registry()
    known = profiles.load_profiles(registry)
    return {
        alias: profile.key
        for profile in known
        for alias in (*profile.registry_keys, *profile.service_names, profile.key)
    }


def _evaluate_harness_attribution(
    row: Mapping[str, Any], profile_map: Mapping[str, str]
) -> dict[str, Any] | None:
    harness = str(row.get("harness") or "").strip()
    if not harness:
        return None
    tasks_24h = _to_optional_int(row.get("tasks_24h")) or 0
    unattributed_24h = _to_optional_int(row.get("unattributed_24h")) or 0
    tasks_7d = _to_optional_int(row.get("tasks_7d")) or 0
    unattributed_7d = _to_optional_int(row.get("unattributed_7d")) or 0
    ratio_24h = (unattributed_24h / tasks_24h) if tasks_24h > 0 else 0.0
    ratio_7d = (unattributed_7d / tasks_7d) if tasks_7d > 0 else 0.0
    drop_24h = tasks_24h >= ATTRIBUTION_MIN_TASKS_24H and ratio_24h >= ATTRIBUTION_WARN_RATIO
    drop_7d = tasks_7d >= ATTRIBUTION_MIN_TASKS_7D and ratio_7d >= ATTRIBUTION_WARN_RATIO
    return {
        "harness": harness,
        "profile": profile_map.get(harness, ""),
        "tasks_24h": tasks_24h,
        "unattributed_24h": unattributed_24h,
        "unattributed_ratio_24h": round(ratio_24h, 4),
        "tasks_7d": tasks_7d,
        "unattributed_7d": unattributed_7d,
        "unattributed_ratio_7d": round(ratio_7d, 4),
        "drop_24h": drop_24h,
        "drop_7d": drop_7d,
        "drop": drop_24h or drop_7d,
    }


def _format_attribution_drop(entry: Mapping[str, Any]) -> str:
    harness = str(entry["harness"])
    tasks_7d = int(entry["tasks_7d"])
    unattr_7d = int(entry["unattributed_7d"])
    pct_7d = float(entry["unattributed_ratio_7d"]) * 100.0
    tasks_24h = int(entry["tasks_24h"])
    unattr_24h = int(entry["unattributed_24h"])
    pct_24h = float(entry["unattributed_ratio_24h"]) * 100.0
    if entry["drop_7d"] and entry["drop_24h"]:
        return (
            f"{harness}: {unattr_7d}/{tasks_7d} ({pct_7d:.1f}%) unattributed in "
            f"{ATTRIBUTION_WINDOW_DAYS}d ({unattr_24h}/{tasks_24h}, {pct_24h:.1f}% in 24h)"
        )
    if entry["drop_7d"]:
        return (
            f"{harness}: {unattr_7d}/{tasks_7d} ({pct_7d:.1f}%) unattributed in "
            f"{ATTRIBUTION_WINDOW_DAYS}d"
        )
    return (
        f"{harness}: {unattr_24h}/{tasks_24h} ({pct_24h:.1f}%) unattributed in 24h "
        f"({unattr_7d}/{tasks_7d}, {pct_7d:.1f}% in {ATTRIBUTION_WINDOW_DAYS}d)"
    )


def _attribution_fix(drops: list[dict[str, Any]], config_path: Path | None) -> str:
    affected_profiles = list(
        dict.fromkeys(str(entry["profile"]) for entry in drops if entry["profile"])
    )
    base = "verify hook/plugin workdir emission and session attribution"
    if not affected_profiles:
        return base
    reconfigure = " and ".join(
        f"`{doctor_harness.cli_command(f'harness configure {key}', config_path)}`"
        for key in affected_profiles
    )
    return f"{base}, and rerun {reconfigure}"


def harness_attribution_check(run: facts.SqlRunner, *, config_path: Path | None = None) -> Check:
    """Check per-harness root task project attribution in `task_diagnostics_snapshot`."""
    sql = _HARNESS_ATTRIBUTION_SQL.format(days=ATTRIBUTION_WINDOW_DAYS)
    try:
        rows = _parse_rows(run(sql))
    except (facts.FactsError, ValueError, KeyError) as exc:
        return check("harness_attribution", "info", f"not checked: {type(exc).__name__}")
    profile_map = _harness_profile_map()
    evaluated = [
        entry
        for row in rows
        if (entry := _evaluate_harness_attribution(row, profile_map)) is not None
    ]
    drops = [entry for entry in evaluated if entry["drop"]]
    if drops:
        reasons = "; ".join(_format_attribution_drop(entry) for entry in drops)
        return check(
            "harness_attribution",
            "warn",
            f"harness attribution drop: {reasons}",
            _attribution_fix(drops, config_path),
            drops=drops,
            harnesses=evaluated,
        )
    if evaluated:
        names = ", ".join(str(entry["harness"]) for entry in evaluated)
        return check(
            "harness_attribution",
            "pass",
            f"root task attribution healthy across {names}",
            harnesses=evaluated,
        )
    return check(
        "harness_attribution",
        "pass",
        f"no root tasks in task_diagnostics_snapshot in the last {ATTRIBUTION_WINDOW_DAYS} days",
        harnesses=evaluated,
    )


def pipeline_health_checks(
    run: facts.SqlRunner | None,
    *,
    no_run: str = "",
    config_path: Path | None = None,
) -> list[Check]:
    """Run ClickHouse-backed pipeline health checks (hook freshness and harness attribution)."""
    if run is None:
        return [
            check("hook_freshness", "info", f"not checked: {no_run}"),
            check("harness_attribution", "info", f"not checked: {no_run}"),
        ]
    return [
        hook_freshness_check(run, config_path=config_path),
        harness_attribution_check(run, config_path=config_path),
    ]
