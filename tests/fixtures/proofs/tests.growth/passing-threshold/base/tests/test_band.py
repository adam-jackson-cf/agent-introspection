from app import band


def test_puts_an_amount_below_the_limit_in_the_low_band():
    amount = 99
    expected = "low"
    assert band(amount) == expected
