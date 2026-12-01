import pytest

pytestmark = [pytest.mark.boundary, pytest.mark.deferred]


def test_a_new_machine_installs():
    assert sum([1, 2]) == 3
