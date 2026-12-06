"""Uploaded SOPs for the local demo: parse a Markdown or text file into searchable sections.

This is the "bring your own SOP" path. An uploaded file is parsed once, stored in the local demo
store (``documents``) and from then on searched together with the sample SOPs, by the
``search_company_documents`` tool (voice) and by ``POST /api/v1/knowledge/search`` (screen).

Parsing rules (deliberately simple and predictable):
- **Title:** the first ``# Heading`` line, otherwise the file name without its extension.
- **Sections:** every other Markdown heading (``##``, ``###``…) starts a section. Text before the
  first heading becomes an "Overview" section. A file with no headings is one section.
- **Points:** each list item (``-``, ``*``, ``+``, ``1.``, ``1)``) is one point; any other run of
  non-blank lines is one point (a paragraph). Indented continuation lines join their item.

Only UTF-8 text is accepted (``.md``, ``.markdown``, ``.txt``), up to ``MAX_DOCUMENT_BYTES``.
PDF and Word files are not supported: there are no pages, so a citation names the section.
Nothing leaves this computer; this is not Vertex AI Search or any cloud index.
"""

import re
from pathlib import PurePosixPath, PureWindowsPath

from app.schemas.actions import DemoStoreState
from app.schemas.knowledge import (
    DOCUMENT_EXTENSIONS,
    MAX_DOCUMENT_BYTES,
    MAX_UPLOADED_DOCUMENTS,
    ArticleSection,
    UploadedDocument,
)
from app.services.demo_store import DemoStore, append_audit

MAX_SECTIONS = 200
MAX_POINTS = 2_000
MAX_POINT_CHARS = 2_000
MAX_FILE_NAME = 120

_HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$")
_LIST_ITEM = re.compile(r"^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+(.*)$")
_EMPHASIS = re.compile(r"(\*\*|__)(.+?)\1")


class DocumentRejected(ValueError):
    """The upload cannot be used; ``reasons`` say why in plain words."""

    def __init__(self, reasons: list[str]) -> None:
        super().__init__("; ".join(reasons))
        self.reasons = reasons


def clean_file_name(raw: str) -> str:
    """The base name only (no folders), checked for a supported extension."""
    name = PureWindowsPath(PurePosixPath(raw.strip()).name).name.strip()
    reasons: list[str] = []
    if not name:
        reasons.append("The file needs a name.")
    elif len(name) > MAX_FILE_NAME:
        reasons.append(f"The file name must be {MAX_FILE_NAME} characters or fewer.")
    elif any(not ch.isprintable() for ch in name):
        reasons.append("The file name contains characters that cannot be shown.")
    elif not name.lower().endswith(DOCUMENT_EXTENSIONS):
        reasons.append(
            "Only text and Markdown files can be uploaded ("
            + ", ".join(DOCUMENT_EXTENSIONS)
            + "). PDF and Word files are not supported in this demo."
        )
    if reasons:
        raise DocumentRejected(reasons)
    return name


def parse_document(file_name: str, content: str) -> tuple[str, tuple[ArticleSection, ...]]:
    """Title and sections of an SOP file. Raises ``DocumentRejected`` if nothing usable is in it."""
    size = len(content.encode("utf-8"))
    if size == 0 or not content.strip():
        raise DocumentRejected(["The file is empty."])
    if size > MAX_DOCUMENT_BYTES:
        raise DocumentRejected(
            [f"The file is {size:,} bytes; the limit is {MAX_DOCUMENT_BYTES:,} bytes."]
        )
    if "\x00" in content:
        raise DocumentRejected(["The file is not plain text."])

    title: str | None = None
    sections: list[tuple[str, list[str]]] = []
    heading = "Overview"
    points: list[str] = []
    current: list[str] = []  # lines of the point being read
    in_item = False

    def end_point() -> None:
        nonlocal current, in_item
        text = _clean(" ".join(current))
        if text:
            points.append(text[:MAX_POINT_CHARS])
        current, in_item = [], False

    def end_section() -> None:
        nonlocal points
        end_point()
        if points:
            sections.append((heading, points))
        points = []

    for line in content.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        match = _HEADING.match(line)
        if match:
            text = _clean(match.group(2))
            if title is None and len(match.group(1)) == 1 and not sections and not points:
                end_point()
                if not points:
                    title = text or None
                    continue
            end_section()
            heading = text or f"Section {len(sections) + 1}"
            continue
        if not line.strip():
            end_point()
            continue
        item = _LIST_ITEM.match(line)
        if item:
            end_point()
            current, in_item = [item.group(1)], True
        elif in_item and line[:1].isspace():
            current.append(line.strip())
        else:
            if in_item:
                end_point()
            current.append(line.strip())
    end_section()

    if not sections:
        raise DocumentRejected(["No text was found in the file."])
    if len(sections) > MAX_SECTIONS:
        raise DocumentRejected([f"The file has more than {MAX_SECTIONS} sections."])
    if sum(len(p) for _, p in sections) > MAX_POINTS:
        raise DocumentRejected([f"The file has more than {MAX_POINTS} paragraphs or items."])

    stem = re.sub(r"[_-]+", " ", file_name.rsplit(".", 1)[0]).strip()
    return (
        (title or stem or file_name)[:200],
        tuple(ArticleSection(heading=h[:200], points=tuple(p)) for h, p in sections),
    )


def add_document(store: DemoStore, raw_file_name: str, content: str) -> UploadedDocument:
    """Parses and saves an uploaded SOP. Raises ``DocumentRejected`` (nothing saved) if unusable."""
    file_name = clean_file_name(raw_file_name)
    title, sections = parse_document(file_name, content)

    def save(state: DemoStoreState) -> UploadedDocument:
        if len(state.documents) >= MAX_UPLOADED_DOCUMENTS:
            raise DocumentRejected(
                [f"{MAX_UPLOADED_DOCUMENTS} documents are already uploaded; delete one first."]
            )
        if any(d.file_name.lower() == file_name.lower() for d in state.documents):
            raise DocumentRejected(
                [f"{file_name} is already uploaded; delete it first to replace it."]
            )
        at = store.clock()
        document = UploadedDocument(
            id=f"DOC-{state.next_document_seq:04d}",
            title=title,
            file_name=file_name,
            sections=sections,
            size_bytes=len(content.encode("utf-8")),
            uploaded_at=at,
        )
        state.next_document_seq += 1
        state.documents.append(document)
        append_audit(
            state,
            at,
            "document_uploaded",
            f"{document.id} {file_name!r}: {len(sections)} sections",
            session_id=None,
            record_id=document.id,
        )
        return document

    return store.transact(save)


def delete_document(store: DemoStore, document_id: str) -> bool:
    """Removes an uploaded SOP. False if there is no such document."""

    def remove(state: DemoStoreState) -> bool:
        kept = [d for d in state.documents if d.id != document_id]
        if len(kept) == len(state.documents):
            return False
        state.documents = kept
        append_audit(
            state,
            store.clock(),
            "document_deleted",
            f"{document_id} deleted",
            session_id=None,
            record_id=document_id,
        )
        return True

    return store.transact(remove)


def _clean(text: str) -> str:
    """Whitespace collapsed and **bold** / __bold__ markers removed (they read badly aloud)."""
    return " ".join(_EMPHASIS.sub(r"\2", text).split())
