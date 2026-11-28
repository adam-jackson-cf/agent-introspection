from shop import (
    catalog,
)
from shop.billing import bill
from shop.catalog import price


def main(value: int) -> int:
    return bill(value) + price(value) + catalog.price(value)
