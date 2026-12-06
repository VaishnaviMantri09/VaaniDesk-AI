"""Helpers shared by the write actions (field updates and workflows)."""

from collections.abc import Sequence

from pydantic import ValidationError

from app.schemas.actions import ProposalAmbiguous, ProposalNotFound
from app.schemas.inventory import (
    MAX_STOCK_CANDIDATES,
    Product,
    ProductCandidate,
    StockStatus,
    StockUnit,
)
from app.services.inventory import match_products

STATUS_WORDS: dict[StockStatus, str] = {
    "in-stock": "in stock",
    "low": "low stock",
    "out-of-stock": "out of stock",
}

_UNIT_WORDS: dict[StockUnit, tuple[str, str]] = {
    "pcs": ("piece", "pieces"),
    "box": ("box", "boxes"),
    "coil": ("coil", "coils"),
    "pack": ("pack", "packs"),
}


class ActionNoLongerValid(Exception):
    """A confirmed action broke a rule when re-checked at commit time. Nothing was written."""

    def __init__(self, reasons: list[str]) -> None:
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def format_count(value: int) -> str:
    """Indian digit grouping, as the frontend shows quantities: 100000 -> "1,00,000"."""
    digits = str(abs(value))
    if len(digits) > 3:
        head, tail = digits[:-3], digits[-3:]
        groups: list[str] = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        digits = ",".join([*groups, tail])
    return f"-{digits}" if value < 0 else digits


def unit_word(quantity: int, unit: StockUnit) -> str:
    singular, plural = _UNIT_WORDS[unit]
    return singular if quantity == 1 else plural


def quantity_text(quantity: int, unit: StockUnit) -> str:
    return f"{format_count(quantity)} {unit_word(quantity, unit)}"


def product_label(product: Product) -> str:
    return f"{product.name} ({product.sku})"


def normalize_text(value: str | None) -> str:
    """Trims and collapses whitespace, as the frontend normalises reasons."""
    return " ".join((value or "").split())


def describe_errors(exc: ValidationError) -> list[str]:
    """One line per problem. Never echoes the input."""
    return [
        f"{'.'.join(str(part) for part in error['loc']) or 'arguments'}: {error['msg']}"
        for error in exc.errors(include_input=False, include_url=False)
    ]


def resolve_product(
    query: str, products: Sequence[Product]
) -> Product | ProposalAmbiguous | ProposalNotFound:
    """Exactly one product, or why not: same matching rule as ``check_product_stock``."""
    normalized = " ".join(query.split())
    matches = match_products(normalized, products)
    if not matches:
        return ProposalNotFound(query=normalized)
    if len(matches) > 1:
        return ProposalAmbiguous(
            query=normalized,
            total_matches=len(matches),
            matches=[
                ProductCandidate(id=p.id, sku=p.sku, name=p.name)
                for p in matches[:MAX_STOCK_CANDIDATES]
            ],
        )
    return matches[0]
