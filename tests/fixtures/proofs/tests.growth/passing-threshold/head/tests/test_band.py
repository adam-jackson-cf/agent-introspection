from app import band


def test_puts_an_amount_below_the_limit_in_the_low_band():
    amount = 99
    expected = "low"
    assert band(amount) == expected


def test_puts_an_amount_at_the_limit_in_the_high_band():
    amount = 100
    expected = "high"
    assert band(amount) == expected
