"""Lenient product matching for spoken queries (``match_products``), on top of the strict rule."""

import pytest

from app.services.inventory import check_product_stock, find_products, match_products, spoken_terms


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("LED bulbs", ["PRD-005"]),
        ("MCB 32 amp", ["PRD-010"]),
        ("32 amps double pole MCB", ["PRD-010"]),
        ("copper wire 2.5 square mm", ["PRD-002"]),
        ("2.5mm copper wire", ["PRD-002"]),
        ("2.5 square millimetre copper wire coils", ["PRD-002"]),
        ("How many ceiling fans do we have?", ["PRD-013"]),
        ("ceiling fans in stock", ["PRD-013"]),
        ("150mm exhaust fan", ["PRD-014"]),
        ("kitne exhaust fan bache hain", ["PRD-014"]),
        ("a ceiling fan", ["PRD-013"]),
        ("junction boxes", ["PRD-019"]),
        ("zebra crossing", []),
        ("how many do we have", []),
    ],
)
def test_spoken_queries(query: str, expected: list[str]) -> None:
    assert [p.id for p in match_products(query)] == expected


def test_generic_words_stay_ambiguous() -> None:
    assert [p.id for p in match_products("fans")] == ["PRD-013", "PRD-014", "PRD-015", "PRD-016"]
    result = check_product_stock({"query": "fan"}).model_dump()
    assert result["outcome"] == "ambiguous"


def test_the_strict_rule_wins_when_it_matches() -> None:
    # The frontend search rule (find_products) is unchanged and is tried first.
    assert find_products("LED bulbs") == []
    assert [p.id for p in match_products("LED")] == [p.id for p in find_products("LED")]
    assert [p.id for p in match_products("WC-CU25-90")] == ["PRD-002"]


def test_spoken_terms_keep_ampere_but_drop_the_article() -> None:
    assert spoken_terms("a 32 A MCB") == ["32", "a", "mcb"]
    assert spoken_terms("How many 2.5 square mm copper wires do we have?") == [
        "2.5",
        "sq",
        "mm",
        "copper",
        "wire",
    ]
