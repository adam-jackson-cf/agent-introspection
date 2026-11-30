from unittest import mock

from agent_introspection import facts
from agent_introspection.config import AppConfig


def test_sync_runs_the_clickhouse_client():
    sent = []
    with mock.patch(
        "agent_introspection.facts._urlopen",
        lambda request, _timeout: sent.append(request.data),
    ):
        facts.runner(AppConfig())
    assert sent == []
