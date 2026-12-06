"""Parity: the backend's sample inventory must match the frontend source of truth.

The frontend records live in server-only TypeScript (``frontend/src/lib/mock/products.ts``),
which Python cannot import, so these tests read the source and parse its literals. The parser
is deliberately strict: anything it does not recognise fails the test with a message instead of
being skipped, so a format change cannot make the comparison silently pass.

Compared: every product (count, IDs and order) and every ``Product`` field, plus the category
names, which the stock lookup searches. Stock statuses are derived, not stored; both sides lock
the same designed stock picture in their own tests.
"""

import json
import re
from pathlib import Path

import pytest

from app.schemas.inventory import Product
from app.services.inventory import PRODUCT_CATEGORY_LABELS
from app.services.inventory_data import SAMPLE_PRODUCTS

REPO_ROOT = Path(__file__).resolve().parents[2]
FRONTEND_PRODUCTS = REPO_ROOT / "frontend" / "src" / "lib" / "mock" / "products.ts"
FRONTEND_INVENTORY_RULES = REPO_ROOT / "frontend" / "src" / "lib" / "domain" / "inventory.ts"

# Frontend Product field (camelCase) -> backend Product field (snake_case).
FIELD_MAP = {
    "id": "id",
    "sku": "sku",
    "name": "name",
    "category": "category",
    "unit": "unit",
    "availableQty": "available_qty",
    "reorderLevel": "reorder_level",
    "updatedAt": "updated_at",
}

TsValue = str | int

_STRING = r'"(?:[^"\\]|\\.)*"'
_PAIR = re.compile(rf"\s*({_STRING}|[A-Za-z_]\w*)\s*:\s*({_STRING}|-?\d+)\s*(?:,|$)")


def _read(path: Path) -> str:
    if not path.is_file():
        pytest.fail(f"{path} not found: the parity test reads the frontend source of truth.")
    return path.read_text(encoding="utf-8")


def _parse_object(body: str, where: str) -> dict[str, TsValue]:
    """Parses `key: "string"` / `key: 123` pairs. Fails on anything else."""
    text = body.strip()
    record: dict[str, TsValue] = {}
    pos = 0
    while pos < len(text):
        match = _PAIR.match(text, pos)
        if match is None:
            pytest.fail(f"{where}: cannot parse {text[pos : pos + 60]!r}. Update the parser.")
        raw_key, raw_value = match.groups()
        key = json.loads(raw_key) if raw_key.startswith('"') else raw_key
        if key in record:
            pytest.fail(f"{where}: duplicate key {key!r}.")
        record[key] = json.loads(raw_value) if raw_value.startswith('"') else int(raw_value)
        pos = match.end()
    return record


def _frontend_products() -> list[dict[str, TsValue]]:
    source = _read(FRONTEND_PRODUCTS)
    array = re.search(r"export const products: Product\[\] = \[(.*?)^\];", source, re.S | re.M)
    if array is None:
        pytest.fail(f"{FRONTEND_PRODUCTS}: `export const products: Product[] = [...]` not found.")
    body = "\n".join(
        line for line in array.group(1).splitlines() if not line.strip().startswith("//")
    )
    leftover = re.sub(r"\{[^{}]*\}", "", body).replace(",", "").strip()
    if leftover:
        pytest.fail(f"{FRONTEND_PRODUCTS}: unexpected content between records: {leftover[:80]!r}")
    return [
        _parse_object(obj, f"{FRONTEND_PRODUCTS.name} record {n}")
        for n, obj in enumerate(re.findall(r"\{([^{}]*)\}", body), start=1)
    ]


def _frontend_category_labels() -> dict[str, TsValue]:
    source = _read(FRONTEND_INVENTORY_RULES)
    block = re.search(
        r"export const PRODUCT_CATEGORY_LABELS: Record<ProductCategory, string> = \{(.*?)\};",
        source,
        re.S,
    )
    if block is None:
        pytest.fail(f"{FRONTEND_INVENTORY_RULES}: PRODUCT_CATEGORY_LABELS not found.")
    return _parse_object(block.group(1), "PRODUCT_CATEGORY_LABELS")


def test_backend_inventory_matches_frontend_sample_records() -> None:
    frontend = _frontend_products()
    backend = [p.model_dump(mode="json") for p in SAMPLE_PRODUCTS]
    problems: list[str] = []

    if set(Product.model_fields) != set(FIELD_MAP.values()):
        problems.append(f"backend Product fields {sorted(Product.model_fields)} != FIELD_MAP")
    for n, record in enumerate(frontend, start=1):
        if set(record) != set(FIELD_MAP):
            problems.append(
                f"frontend record {record.get('id', n)} has fields {sorted(record)}, "
                f"expected {sorted(FIELD_MAP)}"
            )

    frontend_ids = [record.get("id") for record in frontend]
    backend_ids = [p["id"] for p in backend]
    if frontend_ids != backend_ids:
        problems.append(
            "product IDs or order differ\n"
            f"    frontend: {frontend_ids}\n"
            f"    backend:  {backend_ids}"
        )

    backend_by_id = {p["id"]: p for p in backend}
    for record in frontend:
        mirror = backend_by_id.get(record.get("id"))
        if mirror is None:
            continue  # reported above
        for frontend_field, backend_field in FIELD_MAP.items():
            if frontend_field in record and record[frontend_field] != mirror[backend_field]:
                problems.append(
                    f"{record['id']}.{frontend_field}: frontend {record[frontend_field]!r}, "
                    f"backend {mirror[backend_field]!r}"
                )

    assert not problems, (
        "backend/app/services/inventory_data.py has drifted from "
        "frontend/src/lib/mock/products.ts:\n  " + "\n  ".join(problems)
    )


def test_backend_category_labels_match_frontend() -> None:
    # "other" is backend-only: it lets people save products outside the six sample categories.
    backend = {k: v for k, v in PRODUCT_CATEGORY_LABELS.items() if k != "other"}
    assert backend == _frontend_category_labels()
    assert PRODUCT_CATEGORY_LABELS["other"] == "Other"


# --- The parser itself: strict, so drift cannot hide behind a parsing gap ---


def test_parser_reads_commas_and_escapes_inside_strings() -> None:
    record = _parse_object(r'id: "PRD-1", name: "Wire, 90 m \"FR\"", qty: 0,', "sample")

    assert record == {"id": "PRD-1", "name": 'Wire, 90 m "FR"', "qty": 0}


@pytest.mark.parametrize(
    "body",
    [
        'id: "PRD-1" name: "x"',  # missing comma
        "qty: 1.5",  # decimal
        "qty: someConstant",  # identifier value
        'id: "PRD-1", id: "PRD-2"',  # duplicate key
    ],
)
def test_parser_fails_on_anything_unrecognised(body: str) -> None:
    with pytest.raises(pytest.fail.Exception):
        _parse_object(body, "sample")
