"""Inventory rules and the read-only ``check_product_stock`` tool.

Pure lookups over the products they are given (the assistant passes
``field_updates.current_products``: products saved in the local store, with confirmed stock updates
applied): no I/O, no network calls, and no way to change a record. The stock-status rule and the
search rule mirror the frontend's ``getStockStatus`` and ``filterProducts``
(``frontend/src/lib/domain/inventory.ts``).

The assistant's tools use ``match_products``: the strict frontend rule first, then, only when
that finds nothing, a lenient pass for spoken phrasing (``spoken_terms``).
"""

import re
from collections.abc import Mapping, Sequence

from pydantic import ValidationError

from app.schemas.inventory import (
    MAX_STOCK_CANDIDATES,
    Product,
    ProductCandidate,
    ProductCategory,
    StockCheckAmbiguous,
    StockCheckFound,
    StockCheckInvalidInput,
    StockCheckNotFound,
    StockCheckRequest,
    StockCheckResult,
    StockLevel,
    StockStatus,
)
from app.services.reference_data import reference

CHECK_PRODUCT_STOCK_TOOL = "check_product_stock"

PRODUCT_CATEGORY_LABELS: dict[ProductCategory, str] = {
    "wires-cables": "Wires & cables",
    "lighting": "Lighting",
    "switchgear": "Switchgear",
    "fans": "Fans",
    "conduits-fittings": "Conduits & fittings",
    "tools-fasteners": "Tools & fasteners",
    "other": "Other",
}


def get_stock_status(available_qty: int, reorder_level: int) -> StockStatus:
    """Derived from quantities, never stored. Same rule as the frontend's ``getStockStatus``."""
    if available_qty <= 0:
        return "out-of-stock"
    if available_qty <= reorder_level:
        return "low"
    return "in-stock"


def find_products(query: str, products: Sequence[Product] | None = None) -> list[Product]:
    """Products the query names, in catalogue order.

    1. An exact product ID or SKU (ignoring case) names that one product.
    2. Otherwise, every product whose name, SKU or category name contains every whitespace-
       separated term of the query, ignoring case: the frontend inventory search rule.
    """
    if products is None:
        products = reference().products
    key = query.strip().lower()
    for product in products:
        if key in (product.id.lower(), product.sku.lower()):
            return [product]
    terms = key.split()
    if not terms:
        return []
    return [p for p in products if all(term in _search_text(p) for term in terms)]


# --- Lenient matching for spoken queries ---

# Spoken units -> how the catalogue writes them.
_UNIT_SYNONYMS = {
    "square": "sq",
    "sqmm": "sq mm",
    "millimeter": "mm",
    "millimeters": "mm",
    "millimetre": "mm",
    "millimetres": "mm",
    "amp": "a",
    "amps": "a",
    "ampere": "a",
    "amperes": "a",
    "watt": "w",
    "watts": "w",
    "meter": "m",
    "meters": "m",
    "metre": "m",
    "metres": "m",
    "milliamp": "ma",
    "milliamps": "ma",
}
# Words that ask about stock rather than name a product (English and romanised Hindi/Marathi).
_FILLER = frozenset(
    """
    the an of in on for to is are do does we have has there any some our my me tell about show
    how many much what whats which check please stock stocks inventory available left current
    currently level levels quantity number count piece pieces pcs unit units item items product
    products right now today
    kitna kitne kitni hai hain ka ke ki kya abhi bacha bache bachi kiti aahe
    """.split()
)
_GLUED_UNIT = re.compile(r"(\d)(sq|mm|ma|a|w|m)\b")
_TOKEN = re.compile(r"[a-z0-9]+(?:\.[0-9]+)?")


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith(("ches", "shes", "xes", "sses")):
        return word[:-2]
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def spoken_terms(query: str) -> list[str]:
    """The words of a spoken product query that can name a product, as the catalogue writes them.

    "How many 2.5 square mm copper wires do we have?" -> ["2.5", "sq", "mm", "copper", "wire"].
    """
    text = _GLUED_UNIT.sub(r"\1 \2", query.lower())
    raw = _TOKEN.findall(text)
    terms: list[str] = []
    for index, word in enumerate(raw):
        for part in _UNIT_SYNONYMS.get(word, word).split():
            # "a" is an article unless it follows a number ("32 a" is 32 amperes).
            if part == "a" and not (index > 0 and raw[index - 1][:1].isdigit()):
                continue
            if part in _FILLER:
                continue
            terms.append(_singular(part))
    return terms


def _product_tokens(product: Product) -> set[str]:
    words = _TOKEN.findall(_search_text(product))
    return {_singular(word) for word in words} | {product.sku.lower(), product.id.lower()}


def _term_matches(term: str, tokens: set[str]) -> bool:
    return term in tokens or (len(term) >= 4 and any(t.startswith(term) for t in tokens))


def match_products(query: str, products: Sequence[Product] | None = None) -> list[Product]:
    """``find_products`` (the frontend rule), or a lenient match for spoken phrasing if it finds
    nothing: units normalised ("square" -> "sq", "150mm" -> "150 mm", "amp" -> "a"), question
    words dropped, plurals reduced, and every remaining word matched against whole words of the
    product's name, SKU and category."""
    if products is None:
        products = reference().products
    strict = find_products(query, products)
    if strict:
        return strict
    terms = spoken_terms(query)
    if not terms:
        return []
    return [p for p in products if all(_term_matches(t, _product_tokens(p)) for t in terms)]


def check_product_stock(
    arguments: object, products: Sequence[Product] | None = None
) -> StockCheckResult:
    """The ``check_product_stock`` tool: validates raw tool arguments, then looks up stock.

    Always returns a result, never raises for bad input:
    - ``found``: exactly one product matched; its verified stock figures.
    - ``ambiguous``: several matched; up to ``MAX_STOCK_CANDIDATES`` of them, without stock
      figures, so the caller asks the user which one they mean.
    - ``not_found``: nothing matched.
    - ``invalid_input``: the arguments failed validation; one message per problem.
    """
    try:
        request = StockCheckRequest.model_validate(arguments)
    except ValidationError as exc:
        return StockCheckInvalidInput(errors=_describe_errors(exc))

    query = " ".join(request.query.split())
    matches = match_products(query, products)
    if not matches:
        return StockCheckNotFound(query=query)
    if len(matches) > 1:
        return StockCheckAmbiguous(
            query=query,
            total_matches=len(matches),
            matches=[
                ProductCandidate(id=p.id, sku=p.sku, name=p.name)
                for p in matches[:MAX_STOCK_CANDIDATES]
            ],
        )
    return StockCheckFound(product=_stock_level(matches[0]))


def _search_text(product: Product) -> str:
    return f"{product.name} {product.sku} {PRODUCT_CATEGORY_LABELS[product.category]}".lower()


def _stock_level(product: Product) -> StockLevel:
    return StockLevel(
        id=product.id,
        sku=product.sku,
        name=product.name,
        category=product.category,
        unit=product.unit,
        available_qty=product.available_qty,
        reorder_level=product.reorder_level,
        stock_status=get_stock_status(product.available_qty, product.reorder_level),
        updated_at=product.updated_at,
    )


def _describe_errors(exc: ValidationError) -> list[str]:
    """One line per problem. Never echoes the input, which may be long or arbitrary."""
    return [
        f"{'.'.join(str(part) for part in error['loc']) or 'arguments'}: {error['msg']}"
        for error in exc.errors(include_input=False, include_url=False)
    ]


def stock_result_summary(data: Mapping[str, object]) -> str:
    """One line for a ``check_product_stock`` result (as sent to the model), for the session
    record: what the lookup returned, so a session can be checked afterwards."""
    outcome = data.get("outcome")
    if outcome == "found" and isinstance(product := data.get("product"), Mapping):
        return (
            f"{product.get('id')} {product.get('name')}: {product.get('available_qty')} "
            f"{product.get('unit')} available, {product.get('stock_status')} "
            f"(reorder level {product.get('reorder_level')})"
        )
    if outcome == "ambiguous" and isinstance(matches := data.get("matches"), list):
        ids = ", ".join(str(m.get("id")) for m in matches if isinstance(m, Mapping))
        return f"{data.get('total_matches')} products matched: {ids}"
    if outcome == "not_found":
        return "no product matched"
    if outcome == "invalid_input":
        return "the arguments were not valid"
    return "the lookup failed"
