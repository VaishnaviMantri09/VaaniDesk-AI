"""Company documents (sample SOPs) and the contract of the ``search_company_documents`` tool.

Field meanings match the frontend ``KnowledgeArticle`` type
(``frontend/src/lib/domain/knowledge.ts``); names are snake_case here.
``tests/test_knowledge_parity.py`` keeps the two in step.
"""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

ArticleCategory = Literal[
    "dispatch",
    "returns",
    "inventory",
    "billing",
    "customer-service",
    "safety",
]

MAX_QUESTION_LENGTH = 300
"""Longest question the document search accepts."""

MAX_PASSAGES = 3
"""Most passages a search returns."""


class ArticleSection(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    heading: str = Field(min_length=1)
    points: tuple[str, ...] = Field(min_length=1)


class KnowledgeArticle(BaseModel):
    """One sample SOP. Frozen: the backend can only read company documents."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    id: str = Field(pattern=r"^KB-[A-Za-z0-9-]+$")
    title: str = Field(min_length=1)
    category: ArticleCategory
    summary: str = Field(min_length=1)
    sections: tuple[ArticleSection, ...] = Field(min_length=1)
    tags: tuple[str, ...]
    language: Literal["en-IN", "hi-IN", "mr-IN"]
    owner_id: str = Field(pattern=r"^TM-[A-Za-z0-9-]+$")
    updated_at: AwareDatetime


class DocumentSearchRequest(BaseModel):
    """Arguments of ``search_company_documents``, exactly as the model sends them."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    question: Annotated[
        str,
        Field(
            min_length=1,
            max_length=MAX_QUESTION_LENGTH,
            description=(
                "The user's question about company policy or procedure, in English, e.g. "
                "'How many days do customers have to return damaged goods?'"
            ),
        ),
    ]

    @field_validator("question")
    @classmethod
    def _has_letter_or_digit(cls, value: str) -> str:
        if not any(char.isalnum() for char in value):
            raise ValueError("must contain at least one letter or digit")
        return value


MAX_DOCUMENT_BYTES = 100_000
"""Largest SOP file that can be uploaded (UTF-8 text or Markdown)."""

MAX_UPLOADED_DOCUMENTS = 20
"""Most uploaded SOPs kept in the local demo store at once."""

DOCUMENT_EXTENSIONS = (".md", ".markdown", ".txt")


class UploadedDocument(BaseModel):
    """An SOP uploaded for the local demo. Searched with the sample SOPs; stored locally only."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    id: str = Field(pattern=r"^DOC-\d{4,}$")
    title: str = Field(min_length=1, max_length=200)
    file_name: str = Field(min_length=1, max_length=120)
    sections: tuple[ArticleSection, ...] = Field(min_length=1)
    size_bytes: int = Field(ge=1, le=MAX_DOCUMENT_BYTES)
    uploaded_at: AwareDatetime


PassageSource = Literal["knowledge_base", "uploaded"]
SearchScope = Literal["knowledge-base", "knowledge-base+uploaded"]


class DocumentPassage(BaseModel):
    """One retrieved SOP section, quoted verbatim, with where it came from."""

    article_id: str
    article_title: str
    section_heading: str
    section_anchor: str
    points: list[str]
    link: str | None = Field(
        description="App path of the section, e.g. /knowledge/KB-003#exceptions. None for an "
        "uploaded document, which has no page of its own."
    )
    source: PassageSource = "knowledge_base"
    file_name: str | None = Field(default=None, description="The uploaded file's name.")


class DocumentSearchFound(BaseModel):
    outcome: Literal["found"] = "found"
    source: SearchScope = "knowledge-base"
    question: str
    passages: list[DocumentPassage] = Field(min_length=1, max_length=MAX_PASSAGES)


class DocumentSearchNotFound(BaseModel):
    outcome: Literal["not_found"] = "not_found"
    source: SearchScope = "knowledge-base"
    question: str
    searched_articles: int


class DocumentSearchInvalidInput(BaseModel):
    outcome: Literal["invalid_input"] = "invalid_input"
    errors: list[str] = Field(min_length=1)


DocumentSearchResult = Annotated[
    DocumentSearchFound | DocumentSearchNotFound | DocumentSearchInvalidInput,
    Field(discriminator="outcome"),
]
