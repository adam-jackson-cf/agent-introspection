from __future__ import annotations

import datetime as dt
import http.client
import json
import os
import re
import shutil
import socket
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any, Final, cast
from urllib.parse import urlsplit

from agent_introspection import (
    dashboard_service,
    doctor_harness,
    facts,
    facts_backup,
    hooks,
    preflight,
    producers,
    profiles,
    schedule,
    signoz_detect,
    spool,
)
from agent_introspection.config import (
    DEFAULT_OTLP_ENDPOINT,
    AppConfig,
    ConfigurationError,
    default_config_path,
    is_local_host,
    load_config,
)
from agent_introspection.doctor_harness import Check, check, guarded

HTTP_PORT: Final = profiles.OTLP_PORTS["http"]
GRPC_PORT: Final = profiles.OTLP_PORTS["grpc"]
CONNECT_TIMEOUT_SECONDS: Final = 2
HTTP_TIMEOUT_SECONDS: Final = 2
EMPTY_LOGS_REQUEST: Final = b'{"resourceLogs":[]}'
DASHBOARD_URL_ENV: Final = "INTROSPECTION_CLICKHOUSE_URL"
_UNREACHABLE: Final = "ClickHouse is unreachable (see the signoz check)"
_NO_CLICKHOUSE: Final = "an additional machine has no ClickHouse; run doctor on the host"
_ON_THE_HOST: Final = "run `agent-introspection doctor` on the host"
_LEFT_TO_THE_HOST: Final = {
    "signoz": "SigNoz, its collector, and its ClickHouse run on the host",
    "schedule": "the host's scheduled `facts sync` loads every machine's records",
    "prompt_labels": "the host's `facts sync` labels prompts with its own key",
    "dashboard": "the dashboard reads the host's ClickHouse",
    "daily_anchor_rollups": "the host's ClickHouse maintains daily_anchor_rollups",
}
ROLLUP_STALE_LAG_DAYS: Final = 1
_ROLLUP_REFRESHERS: Final = (facts.ROLLUP_TODAY_REFRESHER, facts.ROLLUP_HISTORY_REFRESHER)
_REQUIRED_FACTS_TABLES: Final = (
    "spans",
    "logs",
    "hook_events",
    "prompt_labels",
    facts.ROLLUP_TABLE,
)
_REQUIRED_FACTS_REFRESHERS: Final = (
    "load_spans",
    "load_logs",
    "load_hook_events",
    *_ROLLUP_REFRESHERS,
)
_SPOOL_SYNC_UNITS: Final = (
    "install the onboarding skill's agent-introspection-spool-sync units, as its "
    "additional-machines workflow describes"
)
_CLICKHOUSE_HTTP_FIX: Final = (
    "point [signoz] clickhouse_url at ClickHouse's HTTP interface on this machine: "
    "SigNoz does not publish port 8123 by default, so publish it on loopback with the "
    "opt-in Compose override in the onboarding skill's "
    "scripts/signoz/docker-compose.clickhouse-http.yaml, or use OrbStack's "
    "http://<clickhouse container>.orb.local:8123"
)
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

type Connect = Callable[[AppConfig], facts.SqlRunner]
type TcpProbe = Callable[[str, int], bool]
type PostProbe = Callable[[str, bytes], int]
type GetProbe = Callable[[str], tuple[int, bytes]]
type StatusProbe = Callable[[], dict[str, Any]]
type DriftProbe = Callable[[facts.SqlRunner, Path | None, Sequence[str]], dict[str, Any]]


@dataclass(frozen=True)
class Options:
    config_path: Path | None = None
    live: bool = False
    drift: bool = False
    inbox: Path | None = None
    fingerprints: Path | None = None
    backup_dir: Path | None = None


@dataclass(frozen=True)
class Probes:
    connect: Connect
    tcp_open: TcpProbe
    post_json: PostProbe
    http_get: GetProbe
    schedule_status: StatusProbe
    spool_sync_status: StatusProbe
    dashboard_status: StatusProbe
    detect: StatusProbe
    drift_report: DriftProbe
    harness: doctor_harness.HarnessProbes


def _connect(host: str, port: int) -> socket.socket:
    return socket.create_connection((host, port), timeout=CONNECT_TIMEOUT_SECONDS)


def _urlopen(request: urllib.request.Request) -> http.client.HTTPResponse:
    return cast(
        http.client.HTTPResponse, urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS)
    )


def _open_local(url: str) -> http.client.HTTPResponse:
    return cast(http.client.HTTPResponse, _LOCAL_OPENER.open(url, timeout=HTTP_TIMEOUT_SECONDS))


type Connector = Callable[[str, int], AbstractContextManager[object]]
type RequestOpener = Callable[[urllib.request.Request], AbstractContextManager[Any]]
type LocalOpener = Callable[[str], AbstractContextManager[Any]]
type DashboardOpener = Callable[[str, float], Any]


@dataclass(frozen=True, slots=True)
class Network:
    connect: Connector = _connect
    urlopen: RequestOpener = _urlopen
    open_local: LocalOpener = _open_local


SYSTEM_NETWORK: Final = Network()


@dataclass(frozen=True, slots=True)
class MachineAccess:
    network: Network = SYSTEM_NETWORK
    signoz: signoz_detect.DetectAccess = signoz_detect.SYSTEM_DETECT
    version: doctor_harness.VersionProbe = doctor_harness.installed_version
    clickhouse: facts.ClickHouseAccess = facts.SYSTEM_CLICKHOUSE
    spool: spool.SpoolAccess = spool.SYSTEM_SPOOL
    dashboard_open: DashboardOpener | None = None


SYSTEM_MACHINE: Final = MachineAccess()


def _drift_report(
    run: facts.SqlRunner, saved_dir: Path | None, services: Sequence[str]
) -> dict[str, Any]:
    return producers.drift_report(run, saved_dir or producers.fingerprint_dir(), services)


def default_probes(
    scheduler: schedule.SchedulerHost = schedule.SYSTEM_HOST,
    machine: MachineAccess = SYSTEM_MACHINE,
) -> Probes:
    return Probes(
        connect=partial(facts.runner, access=machine.clickhouse),
        tcp_open=partial(tcp_open, network=machine.network),
        post_json=partial(post_json, network=machine.network),
        http_get=partial(http_get, network=machine.network),
        schedule_status=lambda: schedule.schedule_status(scheduler),
        spool_sync_status=lambda: schedule.spool_sync_status(scheduler),
        dashboard_status=lambda: dashboard_service.status(
            scheduler, http_get=partial(http_get, network=machine.network)
        ),
        detect=partial(signoz_detect.detect, access=machine.signoz),
        drift_report=_drift_report,
        harness=doctor_harness.HarnessProbes(
            which=shutil.which,
            version=machine.version,
            environ=os.environ,
            home=Path.home(),
        ),
    )


def tcp_open(host: str, port: int, network: Network = SYSTEM_NETWORK) -> bool:
    try:
        with network.connect(host, port):
            return True
    except OSError:
        return False


def post_json(url: str, body: bytes, network: Network = SYSTEM_NETWORK) -> int:
    request = urllib.request.Request(
        url, data=body, method="POST", headers={"Content-Type": "application/json"}
    )
    try:
        with network.urlopen(request) as response:
            return int(response.status)
    except urllib.error.HTTPError as exc:
        with exc:
            return exc.code


def http_get(url: str, network: Network = SYSTEM_NETWORK) -> tuple[int, bytes]:
    try:
        with network.open_local(url) as response:
            return int(response.status), response.read(dashboard_service.READINESS_MAX_BYTES)
    except urllib.error.HTTPError as exc:
        with exc:
            is_json = (
                exc.headers is not None and exc.headers.get_content_type() == "application/json"
            )
            body = exc.read(4096) if is_json and exc.fp is not None else b""
            return exc.code, body


def _service_name(item: object) -> str:
    return item if isinstance(item, str) else str(cast(Mapping[str, object], item)["service"])


def _address(url: str) -> tuple[str, int]:
    parts = urlsplit(url)
    return parts.hostname or "", parts.port or (443 if parts.scheme == "https" else 80)


def _grpc_in_use(found: list[Check]) -> list[Check]:
    users = sorted({
        str(item.get("harness"))
        for item in found
        if item["name"] == "export_settings" and "satisfied (grpc)" in item["detail"]
    })
    if not users:
        return found
    return [
        {
            **item,
            "status": "warn",
            "fix": f"{', '.join(users)} export over OTLP/gRPC: publish the collector's port "
            f"{GRPC_PORT}, or switch their exporter to OTLP/HTTP",
        }
        if item["name"] == "collector_grpc" and item["status"] == "info"
        else item
        for item in found
    ]


def _not_on_this_machine(name: str) -> Check:
    reason = _LEFT_TO_THE_HOST[name]
    return check(name, "info", f"not checked on an additional machine: {reason}", _ON_THE_HOST)


def _parse_json_rows(raw: str) -> list[dict[str, Any]]:
    return [cast(dict[str, Any], json.loads(line)) for line in raw.splitlines() if line.strip()]


def _parse_iso_date(raw: Any) -> dt.date | None:
    if not isinstance(raw, str) or len(raw) < 10:
        return None
    try:
        return dt.date.fromisoformat(raw[:10])
    except ValueError:
        return None


def _query_rollup_summary(run: facts.SqlRunner) -> dict[str, Any]:
    raw = run(
        "SELECT count() AS rows, uniqExact(date) AS active_days, "
        "if(count() > 0, toString(min(date)), '') AS min_date, "
        "if(count() > 0, toString(max(date)), '') AS max_date "
        f"FROM {facts.DATABASE}.{facts.ROLLUP_TABLE} FINAL "
        "WHERE tasks > 0 FORMAT JSONEachRow"
    )
    rows = _parse_json_rows(raw)
    return rows[0] if rows else {"rows": 0, "active_days": 0, "min_date": "", "max_date": ""}


def _query_snapshot_summary(run: facts.SqlRunner) -> dict[str, Any]:
    raw = run(
        "SELECT count() AS rows, "
        "if(count() > 0, toString(toDate(max(start_ts), 'UTC')), '') AS max_date "
        f"FROM {facts.DATABASE}.task_diagnostics_snapshot FORMAT JSONEachRow"
    )
    rows = _parse_json_rows(raw)
    return rows[0] if rows else {"rows": 0, "max_date": ""}


_CH_CODE_RE: Final = re.compile(r"\bCode:\s*(\d+)\b")
_CH_ERROR_NAME_RE: Final = re.compile(r"\b([A-Z]{2,}(?:_[A-Z0-9]+)+)\b")


def _is_empty_clickhouse_time(raw: Any) -> bool:
    if raw is None:
        return True
    text = str(raw).strip()
    return not text or text.startswith(("1970-01-01", "0000-00-00"))


def _safe_exception_tag(raw: Any) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    code_match = _CH_CODE_RE.search(text)
    name_match = _CH_ERROR_NAME_RE.search(text)
    if code_match and name_match:
        return f"Code: {code_match.group(1)} {name_match.group(1)}"
    if name_match:
        return name_match.group(1)
    if code_match:
        return f"Code: {code_match.group(1)}"
    return ""


def _query_all_view_refreshes(run: facts.SqlRunner) -> list[dict[str, Any]]:
    raw = run(
        "SELECT view, status, last_success_time, last_refresh_time, exception "
        "FROM system.view_refreshes "
        f"WHERE database = '{facts.DATABASE}' "
        "ORDER BY view FORMAT JSONEachRow"
    )
    return _parse_json_rows(raw)


def _query_rollup_refreshers(run: facts.SqlRunner) -> list[dict[str, Any]]:
    names = ", ".join(facts.sql_string(name) for name in _ROLLUP_REFRESHERS)
    raw = run(
        "SELECT view, status, last_success_time, last_refresh_time, exception "
        "FROM system.view_refreshes "
        f"WHERE database = '{facts.DATABASE}' AND view IN ({names}) "
        "ORDER BY view FORMAT JSONEachRow"
    )
    return _parse_json_rows(raw)


def _refresher_row_issue(
    name: str, row: Mapping[str, Any], *, any_running: bool = False
) -> tuple[str, str] | None:
    exc = str(row.get("exception") or row.get("last_exception") or "").strip()
    if exc:
        tag = _safe_exception_tag(exc)
        suffix = f" ({tag})" if tag else ""
        return ("failed", f"{name} reported a refresh error{suffix}")
    status = str(row.get("status") or "").strip()
    if status == "Disabled":
        return ("disabled", f"{name} is Disabled")
    never_succeeded = "last_success_time" in row and _is_empty_clickhouse_time(
        row.get("last_success_time")
    )
    if status == "WaitingForDependencies":
        if any_running and not never_succeeded:
            return None
        return ("waiting", f"{name} is WaitingForDependencies")
    if status != "Running" and never_succeeded and not name.startswith("sweep_"):
        return ("never_succeeded", f"{name} has never succeeded (last_success_time is empty)")
    return None


def _rollup_refresher_issues(
    refreshers: Sequence[Mapping[str, Any]], *, require_present: bool
) -> list[str]:
    by_view = {str(row.get("view", "")): row for row in refreshers if row.get("view")}
    issues: list[str] = []
    for name in _ROLLUP_REFRESHERS:
        row = by_view.get(name)
        if row is None:
            if require_present:
                issues.append(f"{name} missing from system.view_refreshes")
            continue
        found = _refresher_row_issue(name, row)
        if found is not None:
            issues.append(found[1])
    return issues


def _rollup_staleness_issue(
    rollup_max: str, snapshot_max: str, snapshot_rows: int, today: dt.date
) -> str | None:
    if snapshot_rows <= 0:
        return None
    r_day = _parse_iso_date(rollup_max)
    s_day = _parse_iso_date(snapshot_max)
    if r_day is None or s_day is None:
        return None
    lag = (s_day - r_day).days
    if lag > ROLLUP_STALE_LAG_DAYS or (lag >= 1 and s_day < today):
        return (
            f"latest rollup date {rollup_max} lags task_diagnostics_snapshot "
            f"({snapshot_max}) by {lag} day(s)"
        )
    return None


class _Doctor:
    def __init__(self, options: Options, probes: Probes) -> None:
        self.options = options
        self.probes = probes
        self.config = AppConfig()
        self.run: facts.SqlRunner | None = None
        self.enabled: tuple[str, ...] = ()

    @property
    def environ(self) -> Mapping[str, str]:
        return self.probes.harness.environ

    @property
    def no_run(self) -> str:
        return _NO_CLICKHOUSE if self.config.machine.additional else _UNREACHABLE

    def checks(self) -> list[Check]:
        found = guarded("config", self.config_check)
        for name, produce in self._steps():
            found += guarded(name, produce)
        if self.options.drift:
            found += guarded("drift", self.drift_checks)
        return _grpc_in_use(found)

    def _steps(self) -> tuple[tuple[str, Callable[[], Check | list[Check]]], ...]:
        if not self.config.machine.additional:
            return (
                ("signoz", self.signoz_check),
                ("clickhouse_rbac", self._clickhouse_rbac_check),
                ("facts_store", self.facts_store_check),
                ("collector", self.collector_checks),
                ("harnesses", self.harness_checks),
                ("spool", self.spool_check),
                ("schedule", self.schedule_checks),
                ("prompt_labels", self.labels_check),
                ("dashboard", self.dashboard_check),
                ("dashboard_service", self.dashboard_service_check),
                ("facts_backup", self.facts_backup_check),
                ("daily_anchor_rollups", self.daily_anchor_rollups_check),
            )
        return (
            ("signoz", partial(_not_on_this_machine, "signoz")),
            ("collector", self.collector_checks),
            ("harnesses", self.harness_checks),
            ("spool", self.spool_check),
            ("schedule", self.spool_sync_checks),
            ("prompt_labels", partial(_not_on_this_machine, "prompt_labels")),
            ("dashboard", partial(_not_on_this_machine, "dashboard")),
            ("daily_anchor_rollups", partial(_not_on_this_machine, "daily_anchor_rollups")),
        )

    def _cmd(self, subcommand: str) -> str:
        return doctor_harness.cli_command(subcommand, self.options.config_path)

    def _rollup_refresh_fix(self) -> str:
        history_cmd = self._cmd(f"facts refresh {facts.ROLLUP_HISTORY_REFRESHER}")
        today_cmd = self._cmd(f"facts refresh {facts.ROLLUP_TODAY_REFRESHER}")
        install_cmd = self._cmd("facts install")
        return f"run `{history_cmd}` and `{today_cmd}` (or `{install_cmd}`)"

    def _legacy_fix(self) -> str:
        return (
            "reinstall the CLI (`uv tool install --force --reinstall .` in the repo), then "
            f"`{self._cmd('facts schedule install')}` retires the legacy job"
        )

    def _collector_base(self) -> str:
        return (self.config.collector_endpoint or DEFAULT_OTLP_ENDPOINT).rstrip("/")

    def config_check(self) -> Check:
        path = self.options.config_path
        shown = (
            path.expanduser().resolve(strict=False) if path is not None else default_config_path()
        )
        try:
            self.config = load_config(path)
        except ConfigurationError as exc:
            return check(
                "config",
                "fail",
                f"{exc}; the checks below use the defaults",
                f"fix the key the error names, or rerun `{self._cmd('setup')}`",
                path=str(shown),
            )
        if not shown.is_file():
            return check(
                "config",
                "info",
                f"no file at {shown}: the defaults are in use",
                f"run `{self._cmd('setup')}` to choose harnesses and endpoints",
                path=str(shown),
            )
        return check("config", "pass", f"loaded {shown}", path=str(shown))

    def _is_isolated_reader_mode(self, failing: Sequence[Check]) -> bool:
        admin_only = {
            ".".join(preflight.SPAN_TABLE),
            ".".join(preflight.LOG_TABLE),
            "facts_database_grants",
        }
        grants_item = next(
            (item for item in failing if item["name"] == "facts_database_grants"), None
        )
        if (
            self.run is None
            or not failing
            or any(item["name"] not in admin_only for item in failing)
            or (grants_item is not None and "SELECT" in (grants_item.get("missing") or ()))
        ):
            return False
        raw_denied = False
        try:
            self.run(
                "SELECT count() FROM (SELECT 1 FROM signoz_logs.distributed_logs_v2 LIMIT 1) "
                "FORMAT TabSeparated"
            )
        except facts.FactsError as exc:
            text = str(exc)
            raw_denied = (
                "ACCESS_DENIED" in text or "Code: 497" in text or "Not enough privileges" in text
            )
        if not raw_denied:
            return False
        try:
            self.run(
                f"SELECT count() FROM system.tables WHERE database = '{facts.DATABASE}' "
                "FORMAT TabSeparated"
            )
        except facts.FactsError:
            return False
        return True

    def signoz_check(self) -> Check:
        runners: list[facts.SqlRunner] = []

        def connect(config: AppConfig) -> facts.SqlRunner:
            runners.append(self.probes.connect(config))
            return runners[-1]

        result = preflight.report(lambda: self.config, connect)
        checks = cast(list[Check], result["checks"])
        version = next(
            (item["version"] for item in checks if "version" in item),
            None,
        )
        if version is not None and runners:
            self.run = runners[-1]
        failing = [item for item in checks if item["status"] == "fail"]
        names = [item["name"] for item in failing]
        if not failing:
            return check(
                "signoz",
                "pass",
                f"ClickHouse {version}; every preflight check passes",
            )
        if self.run is None:
            return check(
                "signoz",
                "fail",
                f"ClickHouse is unreachable: {failing[0]['detail']}",
                self._unreachable_fix(),
                failing=names,
            )
        if self._is_isolated_reader_mode(failing):
            return check(
                "signoz",
                "pass",
                f"ClickHouse {version} (read-only reader mode); facts reads and "
                "view_refreshes pass (admin write-grant and raw SigNoz table checks "
                "require an admin user)",
                mode="reader",
                skipped_admin_checks=names,
            )
        details = "; ".join(f"{item['name']}: {item['detail']}" for item in failing)
        return check(
            "signoz",
            "fail",
            f"failing preflight checks: {details}",
            "fix each failing check at its owner (ClickHouse version, grants, or SigNoz "
            "columns); never weaken a check",
            failing=names,
        )

    def _unreachable_fix(self) -> str:
        try:
            present = bool(self.probes.detect().get("signoz_present"))
        except OSError as exc:
            return (
                f"`signoz detect` raised {type(exc).__name__}: check that SigNoz is running "
                "and that [signoz] in the config names it"
            )
        if present:
            return (
                "SigNoz is present but its ClickHouse HTTP interface does not answer: "
                + _CLICKHOUSE_HTTP_FIX
            )
        return (
            "SigNoz seems absent: only if the user asks for a new one, run the onboarding "
            "skill's guided script, scripts/signoz/install-signoz.sh, with --dry-run first "
            "(it refuses when SigNoz exists). An additional machine, which sends to "
            'the host\'s collector, has no SigNoz by design: set [machine] role = "additional" '
            "and export_endpoint"
        )

    def _clickhouse_rbac_check(self) -> Check:
        if self.run is None:
            return check("clickhouse_rbac", "info", f"not checked: {self.no_run}")
        try:
            raw = self.run(
                "SELECT count() FROM (SELECT 1 FROM signoz_logs.distributed_logs_v2 LIMIT 1) "
                "FORMAT TabSeparated"
            ).strip()
        except facts.FactsError as exc:
            text = str(exc)
            if "ACCESS_DENIED" in text or "Code: 497" in text or "Not enough privileges" in text:
                return check(
                    "clickhouse_rbac",
                    "pass",
                    "ClickHouse user is isolated from raw signoz_logs (ACCESS_DENIED)",
                )
            if (
                "UNKNOWN_TABLE" in text
                or "UNKNOWN_DATABASE" in text
                or "Code: 60" in text
                or "Code: 81" in text
            ):
                return check(
                    "clickhouse_rbac",
                    "off",
                    "raw signoz_logs table is absent in this ClickHouse instance",
                )
            return check(
                "clickhouse_rbac",
                "off",
                f"RBAC isolation check inconclusive ({type(exc).__name__})",
            )
        if raw.isdigit():
            return check(
                "clickhouse_rbac",
                "warn",
                "configured ClickHouse user can SELECT from raw signoz_logs.distributed_logs_v2",
                "provision a read-only introspection_reader role "
                "(facts.reader_role_statements()) for diagnose and dashboard reads",
            )
        return check(
            "clickhouse_rbac",
            "off",
            "ClickHouse RBAC isolation not probed in this environment",
        )

    def facts_store_check(self) -> Check:
        if self.run is None:
            return check("facts_store", "info", f"not checked: {self.no_run}")
        install_fix = f"run `{self._cmd('facts install')}`"
        try:
            raw = self.run(
                f"SELECT name FROM system.tables WHERE database = '{facts.DATABASE}' "
                "FORMAT JSONEachRow"
            )
            present = {
                str(row["name"])
                for row in _parse_json_rows(raw)
                if isinstance(row.get("name"), str)
            }
        except (facts.FactsError, ValueError, KeyError) as exc:
            return check(
                "facts_store",
                "fail",
                f"could not inspect {facts.DATABASE} schema ({type(exc).__name__})",
                install_fix,
            )
        missing_tables = [name for name in _REQUIRED_FACTS_TABLES if name not in present]
        missing_refreshers = [name for name in _REQUIRED_FACTS_REFRESHERS if name not in present]
        if missing_tables or missing_refreshers:
            parts: list[str] = []
            if missing_tables:
                parts.append(f"missing tables: {', '.join(missing_tables)}")
            if missing_refreshers:
                parts.append(f"missing refreshers: {', '.join(missing_refreshers)}")
            return check(
                "facts_store",
                "fail",
                f"{facts.DATABASE} schema incomplete ({'; '.join(parts)})",
                install_fix,
                missing_tables=missing_tables,
                missing_refreshers=missing_refreshers,
            )
        refresher_issue = self._facts_refresher_health_check(install_fix)
        if refresher_issue is not None:
            return refresher_issue
        return check(
            "facts_store",
            "pass",
            f"{facts.DATABASE} tables and core refreshers are installed",
        )

    def _facts_refresher_health_check(self, install_fix: str) -> Check | None:
        assert self.run is not None
        try:
            refreshes = _query_all_view_refreshes(self.run)
        except (facts.FactsError, ValueError, KeyError):
            return None
        by_kind: dict[str, list[str]] = {
            "failed": [],
            "waiting": [],
            "never_succeeded": [],
            "disabled": [],
        }
        issues: list[str] = []
        any_running = any(str(row.get("status") or "").strip() == "Running" for row in refreshes)
        for row in refreshes:
            view_name = str(row.get("view") or "").strip()
            if not view_name:
                continue
            found = _refresher_row_issue(view_name, row, any_running=any_running)
            if found is not None:
                by_kind[found[0]].append(view_name)
                issues.append(found[1])
        if by_kind["failed"] or by_kind["waiting"] or by_kind["never_succeeded"]:
            refresh_fix = (
                f"inspect `agent-introspection facts status` and rerun "
                f"`{self._cmd('facts refresh <view>')}` or `{self._cmd('facts install')}`"
            )
            extra: dict[str, object] = {
                f"{kind}_refreshers": views for kind, views in by_kind.items() if views
            }
            return check(
                "facts_store",
                "fail",
                f"{facts.DATABASE} view refreshers unhealthy ({'; '.join(issues)})",
                refresh_fix,
                **extra,
            )
        if by_kind["disabled"]:
            return check(
                "facts_store",
                "warn",
                f"{facts.DATABASE} view refreshers disabled ({'; '.join(issues)})",
                install_fix,
                disabled_refreshers=by_kind["disabled"],
            )
        return None

    def collector_checks(self) -> list[Check]:
        base = self._collector_base()
        if self.config.machine.additional:
            checks = [self._host_collector_check(base)]
        else:
            parsed_host, port = _address(base)
            host = parsed_host or "127.0.0.1"
            checks = [
                self._port_check("collector_http", host, port),
                self._port_check("collector_grpc", host, GRPC_PORT),
            ]
        checks.append(self.hooks_endpoint_check())
        if self.options.live:
            checks.append(self.live_check(self.config.otlp_logs_endpoint))
        return checks

    def _host_collector_check(self, base: str) -> Check:
        host, port = _address(base)
        if self.probes.tcp_open(host, port):
            return check(
                "host_collector", "pass", f"the host's collector {host}:{port} accepts connections"
            )
        return check(
            "host_collector",
            "fail",
            f"nothing accepts connections at the host's collector {host}:{port} "
            "([machine] export_endpoint)",
            "on the host, start SigNoz and publish its collector's OTLP ports beyond loopback "
            "(the onboarding skill's additional-machines workflow) and let them through its "
            "firewall; or correct [machine] export_endpoint",
        )

    def _port_check(self, name: str, host: str, port: int) -> Check:
        grpc = port == GRPC_PORT
        label = "OTLP/gRPC" if grpc else "OTLP/HTTP"
        if self.probes.tcp_open(host, port):
            return check(name, "pass", f"{label} {host}:{port} accepts connections")
        if grpc:
            return check(
                name,
                "info",
                f"nothing accepts {label} connections on {host}:{port}; every harness "
                "profile exports over OTLP/HTTP, so only an OTLP/gRPC exporter set by hand "
                "needs it",
                f"only if a harness exports over OTLP/gRPC: publish the collector's port {port}",
            )
        return check(
            name,
            "fail",
            f"nothing accepts {label} connections on {host}:{port}",
            "start the SigNoz collector, or set [signoz] otlp_endpoint to where it listens",
        )

    def hooks_endpoint_check(self) -> Check:
        endpoint = self.config.otlp_logs_endpoint
        host, port = _address(endpoint)
        where = f"{host}:{port}"
        if not self.probes.tcp_open(host, port):
            return check(
                "hooks_endpoint",
                "fail",
                f"nothing accepts connections at the hooks endpoint ({where})",
                "start the collector it names, or correct [hooks] otlp_logs_endpoint",
            )
        base = self._collector_base()
        if self.config.machine.additional and not profiles.on_collector_host(endpoint, base):
            return check(
                "hooks_endpoint",
                "warn",
                f"{where} accepts connections but is not the host's collector "
                f"({_address(base)[0]}): records go to another SigNoz unless both name one machine",
                "remove [hooks] otlp_logs_endpoint from the config, so records go to "
                "[machine] export_endpoint's /v1/logs",
            )
        return check("hooks_endpoint", "pass", f"{where} accepts connections")

    def live_check(self, target: str) -> Check:
        try:
            status = self.probes.post_json(target, EMPTY_LOGS_REQUEST)
        except OSError as exc:
            return check(
                "collector_live",
                "fail",
                f"an empty OTLP/HTTP logs request got no answer ({type(exc).__name__})",
                "start the collector, or correct [hooks] otlp_logs_endpoint",
            )
        if 200 <= status < 300:
            return check(
                "collector_live",
                "pass",
                f"the collector accepted an empty OTLP/HTTP logs request (HTTP {status})",
            )
        return check(
            "collector_live",
            "fail",
            f"the collector answered HTTP {status} to an empty OTLP/HTTP logs request",
            "point [hooks] otlp_logs_endpoint at an OTLP/HTTP logs URL, http://<host>:4318/v1/logs",
        )

    def _telemetry(self, registry: facts.Registry) -> doctor_harness.Telemetry:
        if self.run is None:
            return doctor_harness.Telemetry(skipped=self.no_run)
        services = tuple(registry.harnesses)
        try:
            counts = doctor_harness.telemetry_counts(self.run, services)
        except (facts.FactsError, ValueError, KeyError) as exc:
            return doctor_harness.Telemetry(error=type(exc).__name__)
        divergence: dict[str, int] = {}
        divergence_error = ""
        try:
            divergence = doctor_harness.hook_divergence_counts(self.run)
        except (facts.FactsError, ValueError, KeyError) as exc:
            divergence_error = type(exc).__name__
        host_resources: dict[str, dict[str, int]] = {}
        host_resources_error = ""
        try:
            host_resources = doctor_harness.host_resource_counts(self.run, services)
        except (facts.FactsError, ValueError, KeyError) as exc:
            host_resources_error = type(exc).__name__
        return doctor_harness.Telemetry(
            counts=counts,
            divergence=divergence,
            host_resources=host_resources,
            divergence_error=divergence_error,
            host_resources_error=host_resources_error,
        )

    def _disabled_check(
        self, registry: facts.Registry, telemetry: doctor_harness.Telemetry
    ) -> Check:
        if telemetry.skipped or telemetry.error:
            return check("disabled_harnesses", "info", "not counted: see the telemetry checks")
        sending = [
            harness
            for harness in registry.harnesses
            if harness not in self.enabled
            and telemetry.counts.get(harness, {}).get("last_seen", 0) > 0
        ]
        if not sending:
            return check("disabled_harnesses", "pass", "no harness outside [harnesses] sends rows")
        return check(
            "disabled_harnesses",
            "warn",
            f"{', '.join(sending)} sent rows in the last {doctor_harness.LAST_SEEN_DAYS} days "
            "but is not enabled, so the dashboard and diagnostics leave it out",
            f"add it to [harnesses] enabled (preview with `{self._cmd('harness impact <key>')}`) "
            f"and rerun `{self._cmd('facts install')}`, or stop its export",
            harnesses=sending,
        )

    def harness_checks(self) -> list[Check]:
        registry = facts.load_registry()
        try:
            self.enabled = facts.enabled_harnesses(registry, self.config.harnesses_enabled)
        except ConfigurationError as exc:
            return [check("harnesses", "fail", str(exc), "correct [harnesses] enabled")]
        known = profiles.load_profiles(registry)
        chosen = {
            profile.key: profile
            for profile in (profiles.resolve(key, known) for key in self.enabled)
        }
        telemetry = self._telemetry(registry)
        context = doctor_harness.HarnessContext(
            config=self.config,
            enabled=self.enabled,
            telemetry=telemetry,
            probes=self.probes.harness,
            now=time.time(),
            config_path=self.options.config_path,
        )
        return [
            *(
                item
                for profile in chosen.values()
                for item in doctor_harness.harness_checks(profile, context)
            ),
            self._disabled_check(registry, telemetry),
        ]

    def spool_check(self) -> Check:
        inbox = self.options.inbox or hooks.inbox_dir()
        pending, rejected = spool.backlog(inbox), spool.rejected_count(inbox)
        last = str(spool.read_state(inbox)["last_error_class"])
        home = self.probes.harness.home
        fixes = []
        if rejected:
            fixes.append(
                f"the collector refused {rejected} record file(s), kept in "
                f"{doctor_harness.shown_path(inbox / 'rejected', home)}: fix the cause, then "
                f"move them back into {doctor_harness.shown_path(inbox, home)} to resend "
                "(the loaders deduplicate)"
            )
        if last == "endpoint_misconfigured":
            fixes.append(
                "the hooks endpoint answers as if it were not an OTLP/HTTP logs URL: "
                "point [hooks] otlp_logs_endpoint at http://<host>:4318/v1/logs"
            )
        return check(
            "spool",
            "warn" if fixes else "pass",
            f"{pending} pending, {rejected} rejected"
            + (f"; last send error {last}" if last else ""),
            "; ".join(fixes),
            pending=pending,
            rejected=rejected,
            last_error_class=last,
        )

    def schedule_checks(self) -> list[Check]:
        status = self.probes.schedule_status()
        checks = [self._schedule_check(status)]
        legacy = status.get("legacy")
        if legacy and checks[0]["status"] != "warn":
            checks.append(
                check(
                    "schedule_legacy",
                    "warn",
                    f"the legacy job {legacy['label']} is still installed or loaded",
                    self._legacy_fix(),
                )
            )
        if status.get("scheduler") == "systemd":
            checks.append(self._linger_check(bool(status.get("linger"))))
        return checks

    def _schedule_check(self, status: Mapping[str, Any]) -> Check:
        job = f"{status.get('scheduler')} job {status.get('label') or status.get('unit')}"
        if status.get("installed") and status.get("loaded"):
            return check("schedule", "pass", f"{job} is installed and loaded")
        if self.run is None:
            return check(
                "schedule",
                "info",
                f"{job} is not running; this machine reaches no SigNoz ClickHouse, so it is "
                'not the host (a machine without SigNoz sets [machine] role = "additional" '
                "and runs `spool sync` from the onboarding skill's units)",
            )
        legacy = status.get("legacy") or {}
        if legacy.get("loaded"):
            return check(
                "schedule",
                "warn",
                f"{job} is not running; the legacy job {legacy['label']} still runs the sync",
                self._legacy_fix(),
            )
        schedule_fix = self._cmd("facts schedule install")
        if status.get("installed"):
            return check("schedule", "fail", f"{job} is installed but not loaded", schedule_fix)
        return check(
            "schedule", "fail", f"{job} is not installed on this SigNoz host", schedule_fix
        )

    def spool_sync_checks(self) -> list[Check]:
        skipped = _not_on_this_machine("schedule")
        status = self.probes.spool_sync_status()
        if status.get("scheduler") != "systemd":
            spool_cmd = self._cmd("spool sync")
            return [
                skipped,
                check(
                    "spool_sync",
                    "info",
                    f"no spool-sync job is bundled for {status.get('platform')}: hook and "
                    f"spool-status records wait until `{spool_cmd}` runs",
                    f"run `{spool_cmd}` every minute from a scheduler you "
                    "set up (launchd on macOS)",
                ),
            ]
        unit = status.get("unit")
        if status.get("installed") and status.get("loaded"):
            timer = check("spool_sync", "pass", f"systemd timer {unit} is installed and active")
        elif status.get("installed"):
            timer = check(
                "spool_sync",
                "fail",
                f"systemd timer {unit} is installed but not active",
                f"systemctl --user enable --now {unit}",
            )
        else:
            timer = check(
                "spool_sync", "fail", f"systemd timer {unit} is not installed", _SPOOL_SYNC_UNITS
            )
        return [skipped, timer, self._linger_check(bool(status.get("linger")))]

    @staticmethod
    def _linger_check(linger: bool) -> Check:
        if linger:
            return check("schedule_linger", "pass", "lingering is on: the timer runs logged out")
        return check(
            "schedule_linger",
            "warn",
            "lingering is off: the timer stops when you log out",
            'loginctl enable-linger "$USER"',
        )

    def labels_check(self) -> Check:
        if self.config.labels_typesafe_key_command is not None:
            return check(
                "prompt_labels", "pass", "[labels] typesafe_key_command is set (not run here)"
            )
        return check(
            "prompt_labels",
            "off",
            "no TypeSafe API key: prompt labels are optional and off",
            "to label prompts, set [labels] typesafe_key_command (a command that prints "
            "the key, such as a Keychain lookup)",
        )

    def _dashboard_url(self) -> tuple[str, str]:
        if self.environ.get(DASHBOARD_URL_ENV) and not self.probes.dashboard_status().get(
            "installed"
        ):
            return self.environ[DASHBOARD_URL_ENV], DASHBOARD_URL_ENV
        return self.config.signoz.clickhouse_url, "[signoz] clickhouse_url"

    def dashboard_service_check(self) -> Check:
        install = (
            f"`{self._cmd('dashboard install --repo <checkout>')}` builds it and "
            "(re)starts the service"
        )
        status = self.probes.dashboard_status()
        if not status.get("installed"):
            return check(
                "dashboard_service",
                "off",
                "the dashboard is not installed as a service",
                f"optional: {install}",
            )
        if not status.get("loaded"):
            return check(
                "dashboard_service",
                "warn",
                "the dashboard service is installed but not running",
                install,
            )
        port = self.config.dashboard.port
        readiness = dashboard_service.check_http_readiness(port, self.probes.http_get)
        if not readiness["ready"]:
            return check(
                "dashboard_service",
                "warn",
                readiness["detail"],
                f"read {dashboard_service.log_file()}, then {install}",
                readiness_state=readiness["state"],
                status_code=readiness["status_code"],
            )
        return check("dashboard_service", "pass", readiness["detail"])

    def dashboard_check(self) -> Check:
        url, source = self._dashboard_url()
        if not is_local_host(urlsplit(url).hostname or ""):
            return check(
                "dashboard",
                "warn",
                f"the URL in {source} is not on this machine, so the dashboard refuses it",
                _CLICKHOUSE_HTTP_FIX,
            )
        try:
            status, body = self.probes.http_get(f"{url.rstrip('/')}/ping")
        except (OSError, http.client.HTTPException) as exc:
            return check(
                "dashboard",
                "warn",
                f"ClickHouse at {source} does not answer /ping ({type(exc).__name__})",
                _CLICKHOUSE_HTTP_FIX,
            )
        if status == 200 and body.strip() == b"Ok.":
            return check("dashboard", "pass", f"ClickHouse at {source} answers /ping")
        return check(
            "dashboard",
            "warn",
            f"ClickHouse at {source} answered /ping with HTTP {status}",
            _CLICKHOUSE_HTTP_FIX,
        )

    def facts_backup_check(self) -> Check:
        if self.run is None:
            return check("facts_backup", "info", f"not checked: {self.no_run}")
        backup_dir = self.options.backup_dir or facts_backup.default_backup_dir()
        try:
            status = facts_backup.backup_status(self.run, backup_dir)
        except (facts.FactsError, ValueError, KeyError) as exc:
            return check(
                "facts_backup",
                "info",
                f"not checked: {type(exc).__name__}",
                f"run `{self._cmd('facts install')}` if the facts store is not set up yet",
            )
        if not status["needs_backup"]:
            oldest = status["oldest_ts"]
            detail = (
                f"no facts history older than {status['retention_days']} days"
                if oldest is None
                else f"facts history starts at {oldest} (within {status['retention_days']} days)"
            )
            return check("facts_backup", "pass", detail)
        if status["has_recent_backup"]:
            return check(
                "facts_backup",
                "pass",
                f"facts history starts at {status['oldest_ts']}; "
                f"latest backup at {status['latest_backup_at']}",
                latest_manifest=status["latest_manifest"],
            )
        tables = ", ".join(status["tables_past_retention"])
        latest = status["latest_backup_at"]
        incomplete = status.get("incomplete_tables") or {}
        prefix = (
            f"{tables} hold history older than {status['retention_days']} days "
            f"(oldest {status['oldest_ts']})"
        )
        if latest is None:
            detail = f"{prefix} and no backup exists"
        elif incomplete:
            stale_tables = ", ".join(sorted(incomplete))
            detail = (
                f"{prefix}; latest backup {latest} is incomplete for {stale_tables} "
                "(live rows exceed backed-up rows)"
            )
        elif status.get("latest_backup_is_recent", False):
            detail = (
                f"{prefix}; latest backup {latest} does not cover the "
                f"{status['retention_days']}-day retention window"
            )
        else:
            detail = f"{prefix}; latest backup {latest} is older than {status['max_age_days']} days"
        extra: dict[str, object] = {
            "tables_past_retention": status["tables_past_retention"],
            "oldest_ts": status["oldest_ts"],
            "latest_backup_at": latest,
        }
        if incomplete:
            extra["incomplete_tables"] = incomplete
        return check(
            "facts_backup",
            "warn",
            detail,
            f"run `{self._cmd('facts backup')}` before any SigNoz upgrade or stack recreation",
            **extra,
        )

    def daily_anchor_rollups_check(self) -> Check:
        if self.run is None:
            return check("daily_anchor_rollups", "info", f"not checked: {self.no_run}")
        try:
            rollup = _query_rollup_summary(self.run)
        except (facts.FactsError, ValueError, KeyError) as exc:
            return self._missing_rollups_check(exc)

        try:
            snapshot = _query_snapshot_summary(self.run)
        except (facts.FactsError, ValueError, KeyError):
            snapshot = {"rows": 0, "max_date": ""}
        try:
            refreshers = _query_rollup_refreshers(self.run)
        except (facts.FactsError, ValueError, KeyError):
            refreshers = []

        rows = int(rollup.get("rows") or 0)
        active_days = int(rollup.get("active_days") or 0)
        min_date = str(rollup.get("min_date") or "")
        max_date = str(rollup.get("max_date") or "")
        snap_rows = int(snapshot.get("rows") or 0)
        snap_max = str(snapshot.get("max_date") or "")

        if rows == 0:
            return self._empty_rollups_check(snap_rows, snap_max, refreshers)

        issues = _rollup_refresher_issues(refreshers, require_present=True)
        today = dt.datetime.now(dt.UTC).date()
        stale = _rollup_staleness_issue(max_date, snap_max, snap_rows, today)
        if stale:
            issues.append(stale)
        span = f" ({min_date} to {max_date})" if min_date and max_date else ""
        summary_text = f"{rows} rows across {active_days} active days{span}"
        if issues:
            return check(
                "daily_anchor_rollups",
                "warn",
                f"{summary_text}; {'; '.join(issues)}",
                self._rollup_refresh_fix(),
                rows=rows,
                active_days=active_days,
                min_date=min_date,
                max_date=max_date,
                snapshot_rows=snap_rows,
                snapshot_max_date=snap_max,
            )
        return check(
            "daily_anchor_rollups",
            "pass",
            f"{summary_text}; refreshers scheduled",
            rows=rows,
            active_days=active_days,
            min_date=min_date,
            max_date=max_date,
            snapshot_rows=snap_rows,
            snapshot_max_date=snap_max,
        )

    def _missing_rollups_check(self, exc: Exception) -> Check:
        assert self.run is not None
        install_cmd = self._cmd("facts install")
        try:
            snapshot = _query_snapshot_summary(self.run)
        except (facts.FactsError, ValueError, KeyError):
            return check(
                "daily_anchor_rollups",
                "info",
                f"not checked: {type(exc).__name__}",
                f"run `{install_cmd}` if the facts store is not set up yet",
            )
        snap_rows = int(snapshot.get("rows") or 0)
        if snap_rows > 0:
            return check(
                "daily_anchor_rollups",
                "fail",
                f"introspection.{facts.ROLLUP_TABLE} is missing or unreadable "
                f"({type(exc).__name__}) while task_diagnostics_snapshot has {snap_rows} rows",
                f"run `{install_cmd}` to create and populate daily_anchor_rollups",
                snapshot_rows=snap_rows,
            )
        return check(
            "daily_anchor_rollups",
            "warn",
            f"introspection.{facts.ROLLUP_TABLE} is missing or unreadable ({type(exc).__name__})",
            f"run `{install_cmd}` to create daily_anchor_rollups",
            snapshot_rows=0,
        )

    def _empty_rollups_check(
        self, snap_rows: int, snap_max: str, refreshers: Sequence[Mapping[str, Any]]
    ) -> Check:
        if snap_rows > 0:
            suffix = f" (latest {snap_max})" if snap_max else ""
            return check(
                "daily_anchor_rollups",
                "fail",
                f"daily_anchor_rollups is empty while task_diagnostics_snapshot has "
                f"{snap_rows} rows{suffix}",
                self._rollup_refresh_fix(),
                rows=0,
                active_days=0,
                min_date="",
                max_date="",
                snapshot_rows=snap_rows,
                snapshot_max_date=snap_max,
            )
        issues = _rollup_refresher_issues(refreshers, require_present=False)
        if issues:
            return check(
                "daily_anchor_rollups",
                "warn",
                f"daily_anchor_rollups has 0 rows (no tasks yet); {'; '.join(issues)}",
                self._rollup_refresh_fix(),
                rows=0,
                active_days=0,
                min_date="",
                max_date="",
                snapshot_rows=0,
            )
        return check(
            "daily_anchor_rollups",
            "pass",
            "no tasks in task_diagnostics_snapshot yet; daily_anchor_rollups has 0 rows",
            rows=0,
            active_days=0,
            min_date="",
            max_date="",
            snapshot_rows=0,
        )

    def drift_checks(self) -> list[Check]:
        if self.run is None:
            return [check("drift", "info", f"not checked: {self.no_run}")]
        found = self.probes.drift_report(self.run, self.options.fingerprints, self.enabled)
        entries = cast(list[Mapping[str, Any]], found.get("services", []))
        if all(entry.get("status") == "no_baseline" for entry in entries):
            checks = [
                check(
                    "drift",
                    "info",
                    "no baseline: no fingerprint is saved",
                    f"run `{self._cmd('producers fingerprint --save')}`",
                )
            ]
        else:
            checks = [self._drift_check(entry) for entry in entries]
        checks += [
            check(
                "drift",
                "warn",
                f"{name} sends telemetry but is not a registered harness",
                f"explore it with `{self._cmd(f'producers profile {name}')}`",
                service=name,
            )
            for name in map(_service_name, found.get("unregistered", []))
        ]
        unnamed = int(found.get("unnamed_rows", 0))
        if unnamed:
            checks.append(
                check(
                    "drift_unnamed",
                    "info",
                    f"{unnamed} rows have an empty service.name, so no harness or producer "
                    "can claim them",
                    f"find when they arrive with `{self._cmd('producers discover')}` (its "
                    "`(empty)` entry), then set OTEL_SERVICE_NAME on the producer that sends "
                    "them",
                    unnamed_rows=unnamed,
                )
            )
        return checks

    def _drift_check(self, entry: Mapping[str, Any]) -> Check:
        service = _service_name(entry)
        status = entry.get("status")
        save = f"`{self._cmd(f'producers fingerprint --save {service}')}`"
        if status == "drifted":
            added = sum(map(len, cast(Mapping[str, list[str]], entry.get("added", {})).values()))
            removed = sum(
                map(len, cast(Mapping[str, list[str]], entry.get("removed", {})).values())
            )
            return check(
                "drift",
                "warn",
                f"{service} gained {added} and lost {removed} span, event, or attribute names "
                "since its saved fingerprint",
                f"see what changed with `{self._cmd(f'producers profile {service}')}`, "
                f"then save a new baseline with {save}",
                service=service,
            )
        if status == "invalid_baseline":
            return check(
                "drift",
                "warn",
                f"{service}'s saved fingerprint is unreadable",
                f"save it again with {save}",
                service=service,
            )
        if status == "unchanged":
            return check(
                "drift", "pass", f"{service} matches its saved fingerprint", service=service
            )
        return check(
            "drift", "info", f"{service} has no saved fingerprint", f"run {save}", service=service
        )


def report(options: Options, probes: Probes) -> dict[str, Any]:
    checks = _Doctor(options, probes).checks()
    summary = dict.fromkeys(doctor_harness.STATUSES, 0)
    for item in checks:
        summary[item["status"]] += 1
    return {"passed": summary["fail"] == 0, "summary": summary, "checks": checks}
