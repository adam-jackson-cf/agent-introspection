from __future__ import annotations

from types import ModuleType

import pytest

from gates.python_quality import scope


@pytest.fixture(scope="module")
def quality_scope() -> ModuleType:
    return scope


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("src/agent_introspection/session_context.py", True),
        ("tests/test_session_context.py", True),
        ("gates/python_quality/scope.py", True),
        (
            ".agents/skills/introspection-onboarding/scripts/tool.py",
            True,
        ),
        (".agents/skills/introspection-onboarding/tool.py", False),
        ("tests/fixtures/proofs/python.quality/PYQ200/passing/repo/src/pkg/big.py", False),
        ("docs/reference/generated.py", False),
        (".ruff_cache/0.15.0/cache.py", False),
        ("src/agent_introspection/.venv/lib/site.py", False),
        ("scripts/ux-probe/node_modules/pkg/tool.py", False),
        ("tests/.tox/py312/lib/site.py", False),
        ("gates/.mypy_cache/3.12/cache.py", False),
        (".tox/py312/lib/site.py", False),
        (".build/generated.py", False),
        ("build/generated.py", False),
        ("src/agent_introspection/build/steps.py", True),
        ("src/agent_introspection/dist/release.py", True),
    ],
)
def test_maintained_python_scope_is_explicit(
    quality_scope: ModuleType, path: str, expected: bool
) -> None:
    assert quality_scope.is_maintained_python_path(path) is expected


def test_excluded_paths_come_from_the_settings_table(quality_scope: ModuleType) -> None:
    assert quality_scope.is_excluded_python_path("tests/fixtures/x.py")
    assert not quality_scope.is_excluded_python_path("tests/test_x.py")
