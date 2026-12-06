import json
from collections import Counter

import pytest
from pydantic import ValidationError

from app.schemas.inventory import (
    MAX_STOCK_CANDIDATES,
    MAX_STOCK_QUERY_LENGTH,
    Product,
    StockCheckAmbiguous,
    StockCheckFound,
    StockCheckInvalidInput,
    StockCheckNotFound,
)
from app.services.inventory import (
    CHECK_PRODUCT_STOCK_TOOL,
    check_product_stock,
    find_products,
    get_stock_status,
)
from app.services.inventory_data import SAMPLE_PRODUCTS

# --- Sample data ---


def test_sample_inventory_ids_and_skus_are_unique() -> None:
    ids = Counter(p.id for p in SAMPLE_PRODUCTS)
    skus = Counter(p.sku for p in SAMPLE_PRODUCTS)

    assert [i for i, n in ids.items() if n > 1] == []
    assert [s for s, n in skus.items() if n > 1] == []


def test_sample_inventory_has_the_designed_stock_picture() -> None:
    by_status: dict[str, list[str]] = {"out-of-stock": [], "low": [], "in-stock": []}
    for p in SAMPLE_PRODUCTS:
        by_status[get_stock_status(p.available_qty, p.reorder_level)].append(p.id)

    assert by_status["out-of-stock"] == ["PRD-001", "PRD-010"]
    assert by_status["low"] == ["PRD-003", "PRD-006", "PRD-011", "PRD-014"]
    assert len(by_status["in-stock"]) == 18


def test_sample_products_cannot_be_changed() -> None:
    product = SAMPLE_PRODUCTS[0]

    with pytest.raises(ValidationError):
        product.available_qty = 999  # type: ignore[misc]

    assert product.available_qty == 0


# --- Stock status rule ---


@pytest.mark.parametrize(
    ("available_qty", "reorder_level", "expected"),
    [
        (0, 40, "out-of-stock"),
        (0, 0, "out-of-stock"),
        (1, 40, "low"),
        (35, 35, "low"),  # exactly at the reorder level is low, as in the frontend
        (36, 35, "in-stock"),
        (1450, 500, "in-stock"),
    ],
)
def test_stock_status_rule(available_qty: int, reorder_level: int, expected: str) -> None:
    assert get_stock_status(available_qty, reorder_level) == expected


# --- check_product_stock: found ---


def test_tool_name() -> None:
    assert CHECK_PRODUCT_STOCK_TOOL == "check_product_stock"


@pytest.mark.parametrize(
    "query",
    [
        "PRD-002",  # product ID
        "prd-002",  # ID, any case
        "WC-CU25-90",  # SKU
        "wc-cu25-90",  # SKU, any case
        "copper wire 2.5",  # name terms
        "  2.5 SQ MM   copper  ",  # terms in any order, case and spacing
    ],
)
def test_finds_one_product_by_id_sku_or_name(query: str) -> None:
    result = check_product_stock({"query": query})

    assert isinstance(result, StockCheckFound)
    assert result.source == "inventory"
    assert result.product.model_dump(mode="json") == {
        "id": "PRD-002",
        "sku": "WC-CU25-90",
        "name": "Copper wire 2.5 sq mm FR, 90 m coil",
        "category": "wires-cables",
        "unit": "coil",
        "available_qty": 64,
        "reorder_level": 40,
        "stock_status": "in-stock",
        "updated_at": "2026-11-30T15:20:00+05:30",
    }


def test_reports_out_of_stock_as_zero() -> None:
    result = check_product_stock({"query": "MCB 32 A"})

    assert isinstance(result, StockCheckFound)
    assert result.product.id == "PRD-010"
    assert result.product.available_qty == 0
    assert result.product.stock_status == "out-of-stock"


def test_reports_low_stock_at_reorder_level() -> None:
    result = check_product_stock({"query": "RCCB"})

    assert isinstance(result, StockCheckFound)
    assert result.product.id == "PRD-011"
    assert (result.product.available_qty, result.product.reorder_level) == (35, 35)
    assert result.product.stock_status == "low"


def test_matches_category_name_like_the_frontend_search() -> None:
    # "Switchgear" appears only in the category name; "RCCB" narrows it to one product.
    result = check_product_stock({"query": "switchgear rccb"})

    assert isinstance(result, StockCheckFound)
    assert result.product.id == "PRD-011"


# --- check_product_stock: ambiguous and not found ---


def test_ambiguous_query_lists_candidates_without_stock_figures() -> None:
    result = check_product_stock({"query": "copper wire"})

    assert isinstance(result, StockCheckAmbiguous)
    assert result.query == "copper wire"
    assert result.total_matches == 3
    assert [m.id for m in result.matches] == ["PRD-001", "PRD-002", "PRD-003"]
    assert set(result.model_dump(mode="json")["matches"][0]) == {"id", "sku", "name"}


def test_ambiguous_query_caps_the_candidate_list() -> None:
    result = check_product_stock({"query": "mm"})
    everything_matching = find_products("mm")

    assert isinstance(result, StockCheckAmbiguous)
    assert result.total_matches == len(everything_matching) > MAX_STOCK_CANDIDATES
    assert [m.id for m in result.matches] == [
        p.id for p in everything_matching[:MAX_STOCK_CANDIDATES]
    ]


@pytest.mark.parametrize("query", ["solar inverter", "PRD-999", "copper wire 6 sq mm"])
def test_unknown_product_is_not_found(query: str) -> None:
    result = check_product_stock({"query": query})

    assert isinstance(result, StockCheckNotFound)
    assert result.query == query
    assert result.source == "inventory"


def test_not_found_echoes_the_normalised_query() -> None:
    result = check_product_stock({"query": "  solar \n inverter  "})

    assert isinstance(result, StockCheckNotFound)
    assert result.query == "solar inverter"


# --- check_product_stock: invalid input ---


@pytest.mark.parametrize(
    ("arguments", "field"),
    [
        ({}, "query"),  # missing
        ({"query": ""}, "query"),
        ({"query": "   "}, "query"),
        ({"query": "?!-"}, "query"),  # no letter or digit
        ({"query": 42}, "query"),  # not a string
        ({"query": None}, "query"),
        ({"query": "x" * (MAX_STOCK_QUERY_LENGTH + 1)}, "query"),
        ({"query": "copper", "quantity": 5}, "quantity"),  # unexpected argument
        ("copper wire", "arguments"),  # not an object
        (None, "arguments"),
    ],
)
def test_invalid_arguments_are_reported_not_raised(arguments: object, field: str) -> None:
    result = check_product_stock(arguments)

    assert isinstance(result, StockCheckInvalidInput)
    assert result.errors
    assert all(message.startswith(f"{field}: ") for message in result.errors)


def test_invalid_input_messages_do_not_echo_the_input() -> None:
    long_query = "z" * (MAX_STOCK_QUERY_LENGTH + 50)

    result = check_product_stock({"query": long_query})

    assert isinstance(result, StockCheckInvalidInput)
    assert long_query not in " ".join(result.errors)


def test_longest_allowed_query_is_accepted() -> None:
    result = check_product_stock({"query": "x" * MAX_STOCK_QUERY_LENGTH})

    assert isinstance(result, StockCheckNotFound)


# --- Contract and read-only behaviour ---


@pytest.mark.parametrize("query", ["PRD-002", "copper wire", "solar inverter", ""])
def test_every_result_is_json_with_an_outcome(query: str) -> None:
    payload = check_product_stock({"query": query}).model_dump(mode="json")

    assert json.loads(json.dumps(payload)) == payload
    assert payload["outcome"] in {"found", "ambiguous", "not_found", "invalid_input"}


def test_lookups_never_change_the_sample_data() -> None:
    before = [p.model_dump() for p in SAMPLE_PRODUCTS]

    for query in ["PRD-001", "copper wire", "mm", "solar inverter", "RCCB"]:
        check_product_stock({"query": query})

    assert [p.model_dump() for p in SAMPLE_PRODUCTS] == before


def test_lookup_uses_only_the_products_it_is_given() -> None:
    only = Product(
        id="PRD-900",
        sku="TEST-1",
        name="Test lamp",
        category="lighting",
        unit="pcs",
        available_qty=7,
        reorder_level=3,
        updated_at="2026-12-01T11:30:00+05:30",
    )

    found = check_product_stock({"query": "lamp"}, products=[only])
    missing = check_product_stock({"query": "copper wire"}, products=[only])

    assert isinstance(found, StockCheckFound)
    assert found.product.available_qty == 7
    assert isinstance(missing, StockCheckNotFound)
