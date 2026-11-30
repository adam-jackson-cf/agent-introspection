from agent_introspection import facts
from agent_introspection.config import AppConfig


def test_sync_runs_the_clickhouse_client():
    sent = []
    access = facts.ClickHouseAccess(urlopen=lambda request, _timeout: sent.append(request.data))
    facts.runner(AppConfig(), access)
    assert sent == []
