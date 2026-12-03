from __future__ import annotations

import pytest

from checks import python_scope


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("src/agent_introspection/session_context.py", True),
        ("tests/test_session_context.py", True),
        ("checks/python_scope.py", True),
        (
            ".agents/skills/introspection-onboarding/scripts/tool.py",
            True,
        ),
        (".agents/skills/introspection-onboarding/tool.py", False),
        ("tests/fixtures/sample.py", False),
        ("docs/reference/generated.py", False),
        (".ruff_cache/0.15.0/cache.py", False),
        ("src/agent_introspection/.venv/lib/site.py", False),
        ("dashboard/node_modules/pkg/tool.py", False),
        ("tests/.tox/py312/lib/site.py", False),
        ("checks/.mypy_cache/3.12/cache.py", False),
        (".tox/py312/lib/site.py", False),
        (".build/generated.py", False),
        ("build/generated.py", False),
        ("src/agent_introspection/build/steps.py", True),
        ("src/agent_introspection/dist/release.py", True),
    ],
)
def test_maintained_python_scope_is_explicit(path: str, expected: bool) -> None:
    assert python_scope.is_maintained_python_path(path) is expected


def test_fixtures_are_excluded_from_python_quality_scope() -> None:
    assert python_scope.is_excluded_python_path("tests/fixtures/x.py")
    assert not python_scope.is_excluded_python_path("tests/test_x.py")
