from __future__ import annotations

import io
import json
import threading
from collections.abc import Iterator
from email.message import Message
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, ClassVar
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit

import pytest

from agent_introspection.cli import main
from agent_introspection.cli.context import MachineAccess
from agent_introspection.cli.dashboard import URL_VARIABLE
from tests.support.http_response import CannedResponse

REGISTRY: dict[str, Any] = {
    "signals": [
        {
            "signal": "friction.interrupt",
            "view": "friction",
            "view_title": "Friction",
            "title": "Interrupted tasks",
            "question": "How often are tasks interrupted?",
            "unit": "%",
        },
        {
            "signal": "work.tasks",
            "view": "work",
            "view_title": "Work",
            "title": "Tasks",
            "question": "What work ran?",
            "unit": "count",
        },
    ],
    "harnesses": [
        {"harness": "claude-code", "label": "Claude Code", "enabled": 1},
        {"harness": "codex_exec", "label": "Codex exec", "enabled": 0},
    ],
    "hidden": [],
}
FRICTION = {
    "view": "friction",
    "data": {"rates": [{"day": f"2026-11-{day:02}"} for day in range(1, 6)]},
    "errors": {},
    "asOf": {"at": "2026-11-18T10:00:00Z", "stale": False, "historyStale": False, "failing": []},
    "contributions": {
        "friction.interrupt": {
            "claude-code": {"state": "route missing", "rows": 0, "from": None},
            "oh-my-pi": {"state": "rows", "rows": 4, "from": None},
        }
    },
}
SESSION = {
    "harness": "claude-code",
    "session": "s-1",
    "data": {"events": [{"seq": index} for index in range(4)]},
}
FACETS = {
    "project_buckets": [{"project_bucket": "agent-introspection", "bucket_class": "code_repo"}],
    "bucket_classes": ["code_repo", "prose_writing"],
}
SESSION_CALLS_PAGE = {
    "harness": "claude-code",
    "session": "s-1",
    "offset": 100,
    "limit": 50,
    "total": 125,
    "rows": [{"at": "2026-11-01 10:00:00", "tool": "Bash", "outcome": "failed"}],
}
SESSION_SIGNALS_PAGE = {
    "harness": "claude-code",
    "session": "s-1",
    "offset": 10,
    "limit": 25,
    "total": 12,
    "rows": [{"at": "2026-11-01 10:01:00", "signal": "interrupt", "turn_id": "t-1"}],
}
SESSION_SAFETY_PAGE = {
    "harness": "oh-my-pi",
    "session": "s-2",
    "offset": 0,
    "limit": 20,
    "total": 2,
    "rows": [
        {
            "at": "2026-11-01 10:02:00",
            "event_family": "policy_block",
            "exposure_tier": "compromise",
            "rule_id": "PN",
        }
    ],
}


def _route(url_path: str, query: dict[str, str], registry: dict[str, Any]) -> tuple[int, object]:
    static_routes: dict[str, object] = {
        "/api/registry": registry,
        "/api/facets": FACETS,
        "/api/session": SESSION,
        "/api/session/calls": SESSION_CALLS_PAGE,
        "/api/session/signals": SESSION_SIGNALS_PAGE,
        "/api/session/safety": SESSION_SAFETY_PAGE,
    }
    if url_path in static_routes:
        return 200, static_routes[url_path]
    if query.get("view") == "friction":
        return 200, FRICTION
    if query.get("view") == "work":
        return 503, {"error": "ClickHouse is down"}
    return 400, {"error": "view must be a known view"}


class FakeDashboard:
    def __init__(self, registry: dict[str, Any] | None = None) -> None:
        self.registry = REGISTRY if registry is None else registry
        self.seen: list[dict[str, Any]] = []

    def __call__(self, url: str, _timeout: float) -> CannedResponse:
        parts = urlsplit(url)
        query = {key: values[0] for key, values in parse_qs(parts.query).items()}
        self.seen.append({"path": parts.path, "host": parts.netloc, **query})
        status, body = _route(parts.path, query, self.registry)
        payload = json.dumps(body).encode()
        if 200 <= status < 300:
            return CannedResponse(payload, status=status)
        raise HTTPError(url, status, "error", Message(), io.BytesIO(payload))

    @property
    def machine(self) -> MachineAccess:
        return MachineAccess(dashboard_open=self)


@pytest.fixture(autouse=True)
def _clear_dashboard_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(URL_VARIABLE, raising=False)


def _run(
    capsys: pytest.CaptureFixture[str],
    *argv: str,
    machine: MachineAccess,
) -> Any:
    assert main(["dashboard", *argv], machine=machine) == 0
    return json.loads(capsys.readouterr().out)


def test_a_view_is_read_with_its_window_and_cut_to_the_requested_rows(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    window = ["--start", "2026-11-01T00:00:00Z", "--end", "2026-11-08T00:00:00Z"]
    result = _run(
        capsys,
        "view",
        "friction",
        *window,
        "--harness",
        "claude-code",
        "--rows",
        "2",
        machine=fake.machine,
    )

    assert fake.seen[-1] == {
        "path": "/api/view",
        "host": "127.0.0.1:4173",
        "view": "friction",
        "start": "2026-11-01T00:00:00Z",
        "end": "2026-11-08T00:00:00Z",
        "harness": "claude-code",
    }
    assert [row["day"] for row in result["data"]["rates"]] == ["2026-11-01", "2026-11-02"]
    assert result["truncated"] == {"rates": 5}


def test_session_drill_down_reads_and_trims_datasets(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    result = _run(capsys, "session", "claude-code", "s-1", "--rows", "2", machine=fake.machine)

    assert fake.seen[-1] == {
        "path": "/api/session",
        "host": "127.0.0.1:4173",
        "harness": "claude-code",
        "session": "s-1",
    }
    assert result["data"]["events"] == [{"seq": 0}, {"seq": 1}]
    assert result["truncated"] == {"events": 4}


def test_views_list_each_views_questions_and_the_enabled_harnesses(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    result = _run(capsys, "views", machine=fake.machine)

    assert [(entry["view"], entry["title"]) for entry in result["views"]] == [
        ("friction", "Friction"),
        ("work", "Work"),
    ]
    assert result["views"][0]["signals"][0]["question"] == "How often are tasks interrupted?"
    assert result["harnesses"] == ["claude-code"]


def test_the_overview_flags_missing_routes_and_keeps_going_past_a_failed_view(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    result = _run(capsys, "overview", "--days", "7", machine=fake.machine)

    friction, work = result["views"]
    assert friction["route_missing"] == ["friction.interrupt (claude-code)"]
    assert friction["datasets"] == {"rates": 5}
    assert "ClickHouse is down" in work["failed"]


def test_a_view_forwards_bucket_class_and_window_mode_filters(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    _run(
        capsys,
        "view",
        "friction",
        "--days",
        "730",
        "--harness",
        "claude-code",
        "--bucket",
        "agent-introspection",
        "--bucket-class",
        "code_repo",
        "--window-mode",
        "active",
        machine=fake.machine,
    )
    req = fake.seen[-1]
    assert req["project_bucket"] == "agent-introspection"
    assert req["bucket_class"] == "code_repo"
    assert req["window_mode"] == "active"
    assert req["harness"] == "claude-code"


def test_overview_forwards_bucket_class_and_window_mode_filters(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    result = _run(
        capsys,
        "overview",
        "--days",
        "180",
        "--bucket",
        "agent-introspection",
        "--bucket-class",
        "code_repo",
        "--window-mode",
        "calendar",
        machine=fake.machine,
    )
    assert result["window"]["project_bucket"] == "agent-introspection"
    assert result["window"]["bucket_class"] == "code_repo"
    assert result["window"]["window_mode"] == "calendar"
    view_reqs = [req for req in fake.seen if req["path"] == "/api/view"]
    assert view_reqs
    for req in view_reqs:
        assert req["project_bucket"] == "agent-introspection"
        assert req["bucket_class"] == "code_repo"
        assert req["window_mode"] == "calendar"


def test_dashboard_cli_normalizes_active_days_window_mode(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    _run(
        capsys,
        "view",
        "friction",
        "--days",
        "30",
        "--window-mode",
        "active_days",
        machine=fake.machine,
    )
    assert fake.seen[-1]["window_mode"] == "active"

    overview_res = _run(
        capsys,
        "overview",
        "--days",
        "30",
        "--window-mode",
        "active_days",
        machine=fake.machine,
    )
    assert overview_res["window"]["window_mode"] == "active"
    assert fake.seen[-1]["window_mode"] == "active"


def test_an_unknown_view_or_a_bad_window_is_a_validation_error(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    for argv in (
        ["view", "nope"],
        ["view", "friction", "--days", "731"],
        ["view", "friction", "--start", "2026-11-01T00:00:00Z"],
    ):
        with pytest.raises(SystemExit) as raised:
            main(["dashboard", *argv], machine=fake.machine)
        assert raised.value.code == 50
    assert "view must be a known view" in capsys.readouterr().err


def test_no_running_dashboard_names_the_command_that_starts_it(
    capsys: pytest.CaptureFixture[str],
) -> None:
    def refused(_url: str, _timeout: float) -> Any:
        raise URLError(ConnectionRefusedError("Connection refused"))

    with pytest.raises(SystemExit) as raised:
        main(["dashboard", "views"], machine=MachineAccess(dashboard_open=refused))

    assert raised.value.code == 60
    assert "dashboard install" in capsys.readouterr().err


def test_without_an_override_the_configured_port_is_read(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    tmp_path: Path,
) -> None:
    monkeypatch.delenv(URL_VARIABLE, raising=False)
    config = tmp_path / "config.toml"
    config.write_text("[dashboard]\nport = 5199\n", encoding="utf-8")
    fake = FakeDashboard()

    assert main(["--config", str(config), "dashboard", "views"], machine=fake.machine) == 0

    assert json.loads(capsys.readouterr().out)["harnesses"] == ["claude-code"]
    assert fake.seen[-1]["host"] == "127.0.0.1:5199"


def test_a_dashboard_address_off_this_machine_is_refused_before_any_request(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(URL_VARIABLE, "http://dashboard.example.com:4173")
    fake = FakeDashboard()

    with pytest.raises(SystemExit) as raised:
        main(["dashboard", "views"], machine=fake.machine)

    assert raised.value.code == 50
    assert "must be an http URL on 127.0.0.1" in capsys.readouterr().err
    assert fake.seen == []


def test_a_signal_an_enabled_harness_cannot_produce_is_listed_only_as_hidden(
    capsys: pytest.CaptureFixture[str],
) -> None:
    hidden = {
        "signal": "work.tasks",
        "view": "work",
        "missing": ["codex"],
        "note": "",
    }
    fake = FakeDashboard(registry={**REGISTRY, "hidden": [hidden]})

    result = _run(capsys, "views", machine=fake.machine)

    shown = {entry["view"]: [s["signal"] for s in entry["signals"]] for entry in result["views"]}
    assert shown == {"friction": ["friction.interrupt"], "work": []}
    assert result["hidden"] == [hidden]


def test_a_negative_row_limit_is_refused_before_any_request(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    with pytest.raises(SystemExit) as raised:
        main(["dashboard", "view", "friction", "--rows", "-1"], machine=fake.machine)

    assert raised.value.code == 2
    assert "--rows must be 0 or more" in capsys.readouterr().err
    assert fake.seen == []


def test_facets_and_views_refresh_hit_expected_endpoints(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    result = _run(capsys, "facets", machine=fake.machine)
    assert result == FACETS
    assert fake.seen[-1] == {"path": "/api/facets", "host": "127.0.0.1:4173"}

    _run(capsys, "facets", "--refresh", machine=fake.machine)
    assert fake.seen[-1] == {
        "path": "/api/facets",
        "host": "127.0.0.1:4173",
        "refresh": "1",
    }

    _run(capsys, "views", "--refresh", machine=fake.machine)
    assert fake.seen[-1] == {
        "path": "/api/registry",
        "host": "127.0.0.1:4173",
        "refresh": "1",
    }


def test_view_and_overview_forward_include_unattributed_hygiene_and_refresh(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    _run(
        capsys,
        "view",
        "friction",
        "--days",
        "14",
        "--include-unattributed",
        "--hygiene",
        "interactive",
        "--refresh",
        machine=fake.machine,
    )
    req = fake.seen[-1]
    assert req["include_unattributed"] == "1"
    assert req["hygiene"] == "interactive"
    assert req["refresh"] == "1"

    _run(
        capsys,
        "view",
        "friction",
        "--days",
        "14",
        "--no-include-unattributed",
        "--hygiene",
        "all",
        machine=fake.machine,
    )
    req_excl = fake.seen[-1]
    assert req_excl["include_unattributed"] == "0"
    assert req_excl["hygiene"] == "all"
    assert "refresh" not in req_excl

    fake.seen.clear()
    overview_res = _run(
        capsys,
        "overview",
        "--days",
        "14",
        "--include-unattributed",
        "--hygiene",
        "interactive",
        "--refresh",
        machine=fake.machine,
    )
    assert overview_res["window"]["include_unattributed"] is True
    assert overview_res["window"]["hygiene"] == "interactive"
    reg_req = next(r for r in fake.seen if r["path"] == "/api/registry")
    assert reg_req["refresh"] == "1"
    view_reqs = [r for r in fake.seen if r["path"] == "/api/view"]
    assert view_reqs
    for view_req in view_reqs:
        assert view_req["include_unattributed"] == "1"
        assert view_req["hygiene"] == "interactive"
        assert view_req["refresh"] == "1"


def test_paginated_session_subcommands_forward_filters_and_pagination(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    calls_res = _run(
        capsys,
        "session-calls",
        "claude-code",
        "s-1",
        "--offset",
        "100",
        "--limit",
        "50",
        "--task-id",
        "task-9",
        "--outcome",
        "failed",
        "--after-ts",
        "2026-11-01 09:00:00",
        "--before-ts",
        "2026-11-01 11:00:00",
        machine=fake.machine,
    )
    assert calls_res == SESSION_CALLS_PAGE
    assert fake.seen[-1] == {
        "path": "/api/session/calls",
        "host": "127.0.0.1:4173",
        "harness": "claude-code",
        "session": "s-1",
        "offset": "100",
        "limit": "50",
        "task_id": "task-9",
        "outcome": "failed",
        "after_ts": "2026-11-01 09:00:00",
        "before_ts": "2026-11-01 11:00:00",
    }

    signals_res = _run(
        capsys,
        "session-signals",
        "claude-code",
        "s-1",
        "--offset",
        "10",
        "--limit",
        "25",
        "--turn-id",
        "t-1",
        "--signal",
        "interrupt",
        machine=fake.machine,
    )
    assert signals_res == SESSION_SIGNALS_PAGE
    assert fake.seen[-1] == {
        "path": "/api/session/signals",
        "host": "127.0.0.1:4173",
        "harness": "claude-code",
        "session": "s-1",
        "offset": "10",
        "limit": "25",
        "turn_id": "t-1",
        "signal": "interrupt",
    }

    safety_res = _run(
        capsys,
        "session-safety",
        "oh-my-pi",
        "s-2",
        "--offset",
        "0",
        "--limit",
        "20",
        "--family",
        "policy_block",
        "--exposure-tier",
        "compromise",
        machine=fake.machine,
    )
    assert safety_res == SESSION_SAFETY_PAGE
    assert fake.seen[-1] == {
        "path": "/api/session/safety",
        "host": "127.0.0.1:4173",
        "harness": "oh-my-pi",
        "session": "s-2",
        "offset": "0",
        "limit": "20",
        "event_family": "policy_block",
        "exposure_tier": "compromise",
    }


def test_session_page_bounds_are_validated_before_any_request(
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeDashboard()
    for argv in (
        ["session-calls", "claude-code", "s-1", "--offset", "-1"],
        ["session-calls", "claude-code", "s-1", "--limit", "0"],
        ["session-safety", "oh-my-pi", "s-2", "--limit", "251"],
    ):
        with pytest.raises(SystemExit) as raised:
            main(["dashboard", *argv], machine=fake.machine)
        assert raised.value.code == 2
    assert fake.seen == []
    assert capsys.readouterr().err


@pytest.mark.parametrize("url", ["http://localhost:4173", "http://[::1]:4173"])
def test_a_loopback_alias_the_dashboard_does_not_serve_is_refused(
    url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(URL_VARIABLE, url)
    fake = FakeDashboard()

    with pytest.raises(SystemExit) as raised:
        main(["dashboard", "views"], machine=fake.machine)

    assert raised.value.code == 50
    assert "the only address the dashboard serves" in capsys.readouterr().err
    assert fake.seen == []


class _LoopbackDashboard(BaseHTTPRequestHandler):
    seen: ClassVar[list[dict[str, Any]]] = []

    def do_GET(self) -> None:
        url = urlsplit(self.path)
        query = {key: values[0] for key, values in parse_qs(url.query).items()}
        _LoopbackDashboard.seen.append({"path": url.path, "host": self.headers["host"], **query})
        status, body = _route(url.path, query, REGISTRY)
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args: object) -> None:
        return


@pytest.fixture
def loopback_dashboard(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[dict[str, Any]]]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _LoopbackDashboard)
    thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
    )
    thread.start()
    monkeypatch.setenv(URL_VARIABLE, f"http://127.0.0.1:{server.server_port}")
    _LoopbackDashboard.seen = []
    try:
        yield _LoopbackDashboard.seen
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


@pytest.mark.boundary
def test_dashboard_cli_reads_from_a_real_loopback_server(
    loopback_dashboard: list[dict[str, Any]], capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["dashboard", "views"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["harnesses"] == ["claude-code"]
    assert loopback_dashboard[-1]["path"] == "/api/registry"


@pytest.mark.boundary
def test_dashboard_cli_reports_an_unreachable_loopback_port(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _LoopbackDashboard)
    port = server.server_port
    server.server_close()
    monkeypatch.setenv(URL_VARIABLE, f"http://127.0.0.1:{port}")

    with pytest.raises(SystemExit) as raised:
        main(["dashboard", "views"])

    assert raised.value.code == 60
    assert "dashboard install" in capsys.readouterr().err
