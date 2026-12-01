import json

from agent_introspection import spool


def test_a_test_passes_a_substitute_host_name_in() -> None:
    access = spool.SpoolAccess(host=lambda: "canary")
    status = {"schema": spool.STATUS_SCHEMA, "event_id": "e", "reported_at": "2026-10-01T00:00:00Z"}

    document = json.loads(spool.build_body([status], access))

    attributes = document["resourceLogs"][0]["resource"]["attributes"]
    assert {"key": "host.name", "value": {"stringValue": "canary"}} in attributes
