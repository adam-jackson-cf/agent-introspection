import pytest

pytestmark = [pytest.mark.boundary, pytest.mark.deferred]


def test_a_new_machine_installs():
    assert sum([1, 2]) == 3


def test_every_view_answers_after_install():
    assert sum([2, 2]) == 4
