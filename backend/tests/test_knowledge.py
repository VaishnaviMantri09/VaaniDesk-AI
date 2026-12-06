"""The read-only ``search_company_documents`` tool over the sample SOPs."""

import pytest

from app.schemas.knowledge import (
    MAX_PASSAGES,
    MAX_QUESTION_LENGTH,
    DocumentSearchFound,
    DocumentSearchInvalidInput,
    DocumentSearchNotFound,
)
from app.services.knowledge import (
    SEARCH_COMPANY_DOCUMENTS_TOOL,
    content_terms,
    search_company_documents,
    section_anchors,
    slugify,
    tokenize,
)
from app.services.knowledge_data import SAMPLE_ARTICLES


def _found(question: str) -> DocumentSearchFound:
    result = search_company_documents({"question": question})
    assert isinstance(result, DocumentSearchFound), f"{question!r} -> {result.outcome}"
    return result


def test_tool_name() -> None:
    assert SEARCH_COMPANY_DOCUMENTS_TOOL == "search_company_documents"


def test_sample_articles_have_unique_ids() -> None:
    ids = [a.id for a in SAMPLE_ARTICLES]

    assert len(ids) == len(set(ids)) == 8


# --- Answers come from the right section ---


@pytest.mark.parametrize(
    ("question", "article_id", "anchor"),
    [
        ("How many days do customers have to return damaged goods?", "KB-003", "standard-returns"),
        ("Can a supervisor approve a late return?", "KB-003", "exceptions"),
        ("When should a delayed delivery be escalated?", "KB-002", "when-to-escalate"),
        ("Can I give a bulk discount?", "KB-008", "approvals"),
        ("Who can approve a discount?", "KB-008", "approvals"),
        ("price approval above 25,000", "KB-008", "approvals"),
        ("What to do when an item is out of stock?", "KB-004", "open-orders"),
        ("reorder procedure for low stock", "KB-004", "reorder-triggers"),
        ("how fast should we respond to an urgent complaint", "KB-006", "response-times"),
        ("safety rules for lifting coils", "KB-007", "handling"),
        ("How many times should coils be counted?", "KB-001", "before-packing"),
        ("When can I mark a dispatch in transit?", "KB-001", "loading"),
        ("How do I correct an invoice?", "KB-005", "invoice-corrections"),
        ("Who approves refunds above ₹25,000?", "KB-005", "credit-notes"),
    ],
)
def test_best_passage_answers_the_question(question: str, article_id: str, anchor: str) -> None:
    best = _found(question).passages[0]

    assert (best.article_id, best.section_anchor) == (article_id, anchor)


def test_passages_quote_the_source_verbatim_with_a_link() -> None:
    result = _found("How many days do customers have to return damaged goods?")
    passage = result.passages[0]
    article = next(a for a in SAMPLE_ARTICLES if a.id == "KB-003")

    assert result.source == "knowledge-base"
    assert passage.article_title == article.title
    assert passage.section_heading == article.sections[0].heading
    assert passage.points == list(article.sections[0].points)
    assert passage.link == "/knowledge/KB-003#standard-returns"


def test_returns_at_most_max_passages_best_first() -> None:
    result = _found("price approval above 25,000")

    assert 1 <= len(result.passages) <= MAX_PASSAGES
    assert result.passages[0].article_id == "KB-008"


# --- Saying "not covered" instead of guessing ---


@pytest.mark.parametrize(
    "question",
    [
        "What is the leave policy?",  # "leave" appears only as "the vehicle leaves"
        "what is the weather today",
        "What does the procedure say?",  # only generic words
        "vehicle",  # one body-text word is not a topic
        "Tell me a joke",
    ],
)
def test_unrelated_questions_are_not_found(question: str) -> None:
    result = search_company_documents({"question": question})

    assert isinstance(result, DocumentSearchNotFound)
    assert result.searched_articles == len(SAMPLE_ARTICLES)


def test_search_with_no_documents_is_not_found() -> None:
    result = search_company_documents({"question": "return window"}, articles=())

    assert isinstance(result, DocumentSearchNotFound)


# --- Invalid input ---


@pytest.mark.parametrize(
    "arguments",
    [
        None,
        {},
        {"question": ""},
        {"question": "?!"},
        {"question": "x" * (MAX_QUESTION_LENGTH + 1)},
        {"question": "returns", "extra": 1},
        {"query": "returns"},
    ],
)
def test_invalid_arguments_are_reported_not_raised(arguments: object) -> None:
    result = search_company_documents(arguments)

    assert isinstance(result, DocumentSearchInvalidInput)
    assert result.errors


def test_invalid_input_never_echoes_the_question() -> None:
    secret = "y" * (MAX_QUESTION_LENGTH + 1)
    result = search_company_documents({"question": secret})

    assert isinstance(result, DocumentSearchInvalidInput)
    assert secret not in " ".join(result.errors)


# --- Text rules ---


def test_tokenize_joins_digit_groups_and_stems() -> None:
    assert tokenize("Refunds above ₹25,000") == ["refund", "abov", "25000"]


def test_content_terms_drop_stop_words_even_after_stemming() -> None:
    assert content_terms("Does the procedure say what happens above 25,000? Please.") == [
        "happen",
        "25000",
    ]


def test_slugify_and_anchors_follow_the_frontend_rule() -> None:
    assert slugify("Standard returns") == "standard-returns"
    assert slugify("Café — Notes!") == "cafe-notes"
    assert section_anchors(["Handling", "Handling", "!!", "Handling"]) == [
        "handling",
        "handling-2",
        "section-3",
        "handling-3",
    ]
