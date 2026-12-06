"""Uploaded SOPs: parsing, saving, and answers with citations (or an honest not found)."""

from pathlib import Path

import pytest

from app.schemas.knowledge import MAX_DOCUMENT_BYTES, MAX_UPLOADED_DOCUMENTS
from app.services.demo_store import DemoStore
from app.services.documents import (
    DocumentRejected,
    add_document,
    clean_file_name,
    delete_document,
    parse_document,
)
from app.services.knowledge import search_company_documents

WARRANTY = """# Warranty claims SOP

Applies to fans and lighting sold by the company.

## Eligibility
- Warranty claims are accepted within 12 months of the invoice date.
- The customer must show the original invoice.
  A photo of the invoice is fine.

## Claim process
1. Log the claim with the product serial number.
2) Send the faulty unit to the service centre within **3 working days**.
"""


def test_parse_markdown_into_title_sections_and_points() -> None:
    title, sections = parse_document("warranty.md", WARRANTY)
    assert title == "Warranty claims SOP"
    assert [(s.heading, s.points) for s in sections] == [
        ("Overview", ("Applies to fans and lighting sold by the company.",)),
        (
            "Eligibility",
            (
                "Warranty claims are accepted within 12 months of the invoice date.",
                "The customer must show the original invoice. A photo of the invoice is fine.",
            ),
        ),
        (
            "Claim process",
            (
                "Log the claim with the product serial number.",
                "Send the faulty unit to the service centre within 3 working days.",
            ),
        ),
    ]


def test_plain_text_without_headings_is_one_section_titled_from_the_file_name() -> None:
    title, sections = parse_document("cash_handling-rules.txt", "Count cash twice.\n\nBank daily.")
    assert title == "cash handling rules"
    assert [(s.heading, s.points) for s in sections] == [
        ("Overview", ("Count cash twice.", "Bank daily."))
    ]


@pytest.mark.parametrize(
    ("name", "content", "reason"),
    [
        ("sop.pdf", "x", "PDF and Word files are not supported"),
        ("sop.md", "   \n  ", "empty"),
        ("sop.md", "x" * (MAX_DOCUMENT_BYTES + 1), "limit"),
        ("sop.md", "# Only a title", "No text"),
        ("sop.md", "a\x00b", "not plain text"),
    ],
)
def test_unusable_uploads_are_rejected(name: str, content: str, reason: str) -> None:
    with pytest.raises(DocumentRejected) as caught:
        parse_document(clean_file_name(name), content)
    assert reason in " ".join(caught.value.reasons)


def test_file_names_lose_their_folders() -> None:
    assert clean_file_name("../../etc/sop.md") == "sop.md"
    assert clean_file_name("C:\\Users\\me\\sop.txt") == "sop.txt"


def test_upload_search_cite_and_delete(tmp_path: Path) -> None:
    store = DemoStore(tmp_path / "store.json")
    document = add_document(store, "warranty.md", WARRANTY)
    assert document.id == "DOC-0001"

    uploaded = store.snapshot().documents
    found = search_company_documents(
        {"question": "How long do customers have to make a warranty claim?"}, uploaded=uploaded
    ).model_dump()
    assert (found["outcome"], found["source"]) == ("found", "knowledge-base+uploaded")
    best = found["passages"][0]
    assert (best["article_id"], best["section_heading"]) == ("DOC-0001", "Eligibility")
    assert (best["source"], best["file_name"], best["link"]) == ("uploaded", "warranty.md", None)
    assert "12 months" in " ".join(best["points"])

    # Sample SOP passages keep their page links.
    sample = search_company_documents(
        {"question": "What is the return window?"}, uploaded=uploaded
    ).model_dump()
    assert sample["passages"][0]["link"].startswith("/knowledge/KB-003#")

    unsupported = search_company_documents(
        {"question": "What is the maternity leave policy?"}, uploaded=uploaded
    ).model_dump()
    assert unsupported["outcome"] == "not_found"
    assert unsupported["searched_articles"] == 9

    with pytest.raises(DocumentRejected):
        add_document(store, "WARRANTY.md", WARRANTY)  # same name: delete first
    assert delete_document(store, "DOC-0001") is True
    assert delete_document(store, "DOC-0001") is False
    assert store.snapshot().documents == []
    assert add_document(store, "warranty.md", WARRANTY).id == "DOC-0002"  # ids are not reused
    events = [e.event for e in store.snapshot().audit]
    assert events == ["document_uploaded", "document_deleted", "document_uploaded"]


def test_upload_limit(tmp_path: Path) -> None:
    store = DemoStore(tmp_path / "store.json")
    for n in range(MAX_UPLOADED_DOCUMENTS):
        add_document(store, f"sop-{n}.txt", f"Rule {n}.")
    with pytest.raises(DocumentRejected, match="delete one first"):
        add_document(store, "one-more.txt", "Rule.")
